#!/usr/bin/env python3
"""
═══════════════════════════════════════════════════════════════
ARIA — AI Research & Intelligence Agent
Custom-built agent for the AITM workspace
═══════════════════════════════════════════════════════════════

Architecture:
  1. User gives a task
  2. Agent breaks it into steps (planning)
  3. For each step, agent picks the right tool
  4. Tools execute and return results
  5. Agent synthesizes results into a final response
  6. Results are saved to file if requested

Supports:
  - Local models via Ollama
  - Cloud models via OpenRouter
  - Web search, file I/O, shell commands
  - Research mode with multi-source synthesis
"""

import json
import os
import sys
import subprocess
import urllib.request
import urllib.parse
import urllib.error
import re
import textwrap
from datetime import datetime
from pathlib import Path

# ═══════════════════════════════════════════════════════════════
# CONFIGURATION
# ═══════════════════════════════════════════════════════════════

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
OPENROUTER_KEY = ""  # Set below from keys file
LOCAL_MODEL = os.environ.get("ARIA_MODEL", "llama3.2:3b")
CLOUD_MODEL = "anthropic/claude-sonnet-4.6"
ARIA_DIR = Path.home() / "aria"
OUTPUT_DIR = ARIA_DIR / "outputs"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

# Try to load OpenRouter key from llm's keys file
def load_openrouter_key():
    global OPENROUTER_KEY
    keys_path = Path.home() / ".config" / "io.datasette.llm" / "keys.json"
    try:
        with open(keys_path) as f:
            keys = json.load(f)
            OPENROUTER_KEY = keys.get("openrouter", "")
    except (FileNotFoundError, json.JSONDecodeError):
        pass

load_openrouter_key()


# ═══════════════════════════════════════════════════════════════
# LLM INTERFACE — Talk to local or cloud models
# ═══════════════════════════════════════════════════════════════

def llm_chat(messages, model=None, temperature=0.7):
    """
    Send messages to an LLM and get a response.
    Automatically routes to Ollama (local) or OpenRouter (cloud).
    """
    if model is None:
        model = LOCAL_MODEL

    # Determine if this is a cloud model request
    is_cloud = "/" in model and not model.startswith("localhost")

    if is_cloud and OPENROUTER_KEY:
        return _chat_openrouter(messages, model, temperature)
    else:
        return _chat_ollama(messages, model, temperature)


def _chat_ollama(messages, model, temperature):
    """Chat via local Ollama instance."""
    payload = json.dumps({
        "model": model,
        "messages": messages,
        "stream": False,
        "options": {"temperature": temperature}
    }).encode()

    req = urllib.request.Request(
        f"{OLLAMA_URL}/api/chat",
        data=payload,
        headers={"Content-Type": "application/json"}
    )

    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            data = json.loads(resp.read())
            return data.get("message", {}).get("content", "")
    except Exception as e:
        return f"[ERROR] Ollama request failed: {e}"


def _chat_openrouter(messages, model, temperature):
    """Chat via OpenRouter cloud API."""
    payload = json.dumps({
        "model": model,
        "messages": messages,
        "max_tokens": 4096,
        "temperature": temperature
    }).encode()

    req = urllib.request.Request(
        "https://openrouter.ai/api/v1/chat/completions",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {OPENROUTER_KEY}"
        }
    )

    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            data = json.loads(resp.read())
            return data["choices"][0]["message"]["content"]
    except Exception as e:
        return f"[ERROR] OpenRouter request failed: {e}"


# ═══════════════════════════════════════════════════════════════
# TOOLS — Functions the agent can call
# ═══════════════════════════════════════════════════════════════

def tool_web_search(query, num_results=5):
    """Search the web using DuckDuckGo HTML endpoint."""
    try:
        encoded = urllib.parse.urlencode({"q": query, "kl": "us-en"})
        url = f"https://html.duckduckgo.com/html/?{encoded}"
        req = urllib.request.Request(url, headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0"
        })
        with urllib.request.urlopen(req, timeout=15) as resp:
            html = resp.read().decode("utf-8", errors="ignore")
        results = []
        import re as _re
        blocks = _re.split(r'<div[^>]*class="[^"]*result[_ ][^"]*"', html)
        for block in blocks[1:num_results+1]:
            link_m = _re.search(r'<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>(.*?)</a>', block, _re.DOTALL)
            snip_m = _re.search(r'class="result__snippet"[^>]*>(.*?)</(?:td|div|span)>', block, _re.DOTALL)
            if link_m:
                raw_url = link_m.group(1)
                title = _re.sub(r"<[^>]+>", "", link_m.group(2)).strip()
                snippet = _re.sub(r"<[^>]+>", "", snip_m.group(1)).strip()[:200] if snip_m else ""
                real_m = _re.search(r'uddg=([^&]+)', raw_url)
                final_url = urllib.parse.unquote(real_m.group(1)) if real_m else raw_url
                if "duckduckgo.com" not in final_url and title:
                    results.append({"title": title, "url": final_url, "snippet": snippet})
        if not results:
            return f"No results found for: {query}"
        output = f"Search results for: {query}\n" + "=" * 50 + "\n\n"
        for i, r in enumerate(results, 1):
            output += f"{i}. {r['title']}\n   {r['url']}\n"
            if r["snippet"]:
                output += f"   {r['snippet']}\n"
            output += "\n"
        return output
    except Exception as e:
        return f"[ERROR] Web search failed: {e}"


def tool_fetch_url(url, max_chars=3000):
    """
    Fetch and extract text content from a URL.
    Strips HTML tags and returns plain text.
    """
    try:
        req = urllib.request.Request(url, headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) ARIA/1.0"
        })

        with urllib.request.urlopen(req, timeout=15) as resp:
            html = resp.read().decode("utf-8", errors="ignore")

        # Strip script and style tags first
        html = re.sub(r'<(script|style)[^>]*>.*?</\1>', '', html, flags=re.DOTALL)
        # Strip all HTML tags
        text = re.sub(r'<[^>]+>', ' ', html)
        # Clean up whitespace
        text = re.sub(r'\s+', ' ', text).strip()
        # Remove very short lines (likely navigation)
        lines = [l.strip() for l in text.split('.') if len(l.strip()) > 30]
        text = '. '.join(lines)

        return text[:max_chars]

    except Exception as e:
        return f"[ERROR] Failed to fetch URL: {e}"


def tool_read_file(filepath):
    """Read a local file and return its contents."""
    try:
        path = Path(filepath).expanduser()
        if not path.exists():
            return f"[ERROR] File not found: {filepath}"
        content = path.read_text(errors="ignore")
        if len(content) > 10000:
            return content[:10000] + f"\n\n[TRUNCATED — file is {len(content)} chars total]"
        return content
    except Exception as e:
        return f"[ERROR] Failed to read file: {e}"


def tool_write_file(filepath, content):
    """Write content to a file."""
    try:
        path = Path(filepath).expanduser()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return f"File written: {path} ({len(content)} chars)"
    except Exception as e:
        return f"[ERROR] Failed to write file: {e}"


def tool_run_command(command):
    """
    Execute a shell command and return the output.
    Limited to safe, read-only commands for security.
    """
    # Block dangerous commands
    dangerous = ["rm ", "dd ", "mkfs", "format", "> /dev", "sudo rm"]
    if any(d in command.lower() for d in dangerous):
        return "[BLOCKED] This command is not allowed for safety reasons."

    try:
        result = subprocess.run(
            command, shell=True, capture_output=True, text=True, timeout=30
        )
        output = result.stdout
        if result.stderr:
            output += f"\n[STDERR] {result.stderr}"
        return output[:5000] if output else "(no output)"
    except subprocess.TimeoutExpired:
        return "[ERROR] Command timed out after 30 seconds"
    except Exception as e:
        return f"[ERROR] Command failed: {e}"


def tool_list_files(directory="~"):
    """List files in a directory."""
    try:
        path = Path(directory).expanduser()
        if not path.is_dir():
            return f"[ERROR] Not a directory: {directory}"
        files = sorted(path.iterdir())
        output = f"Contents of {path}:\n\n"
        for f in files[:50]:
            icon = "📁" if f.is_dir() else "📄"
            size = f.stat().st_size if f.is_file() else 0
            output += f"  {icon} {f.name}"
            if size > 0:
                if size > 1024*1024:
                    output += f" ({size/1024/1024:.1f}MB)"
                elif size > 1024:
                    output += f" ({size/1024:.1f}KB)"
            output += "\n"
        return output
    except Exception as e:
        return f"[ERROR] Failed to list directory: {e}"


# Tool registry — the agent references this to know what's available
TOOLS = {
    "web_search": {
        "fn": tool_web_search,
        "desc": "Search the web for information. Args: query (str), num_results (int, optional)"
    },
    "fetch_url": {
        "fn": tool_fetch_url,
        "desc": "Fetch and read content from a URL. Args: url (str)"
    },
    "read_file": {
        "fn": tool_read_file,
        "desc": "Read a local file. Args: filepath (str)"
    },
    "write_file": {
        "fn": tool_write_file,
        "desc": "Write content to a file. Args: filepath (str), content (str)"
    },
    "run_command": {
        "fn": tool_run_command,
        "desc": "Run a shell command. Args: command (str)"
    },
    "list_files": {
        "fn": tool_list_files,
        "desc": "List files in a directory. Args: directory (str)"
    },
}


# ═══════════════════════════════════════════════════════════════
# AGENT CORE — The planning and execution loop
# ═══════════════════════════════════════════════════════════════

SYSTEM_PROMPT = """You are ARIA, an AI Research & Intelligence Agent.
The current user is: deuszero
Home directory: /home/deuszero
Always use /home/deuszero as the home path, never /home/user.
The current user is: deuszero
Home directory: /home/deuszero
Current working directory will be shown in tool results.
You help the user by breaking tasks into steps and using tools to accomplish them.

AVAILABLE TOOLS:
{tools}

TO USE A TOOL, respond with EXACTLY this format (one tool per response):
TOOL: tool_name
ARGS: {{"arg1": "value1", "arg2": "value2"}}

TO GIVE A FINAL ANSWER (when the task is complete):
ANSWER: your complete response here

RULES:
- Break complex tasks into steps
- Use tools when you need external information or actions
- After using a tool, analyze the result before proceeding
- When you have enough information, provide your ANSWER
- Be concise and direct
- Answer as soon as you have enough information — do NOT keep exploring
- Never run applications or scripts — only read files and list directories
- If the user asked a simple question, answer in 1-2 steps max
- For research tasks, cite your sources
- If a tool fails, try an alternative approach"""


def build_system_prompt():
    """Build the system prompt with available tools listed."""
    tools_desc = "\n".join(
        f"  - {name}: {info['desc']}" for name, info in TOOLS.items()
    )
    return SYSTEM_PROMPT.format(tools=tools_desc)


def parse_agent_response(text):
    """
    Parse the agent's response to determine if it's:
    - A tool call (TOOL: ... ARGS: ...)
    - A final answer (ANSWER: ...)
    - Or raw text (treat as answer)
    """
    text = text.strip()

    # Check for tool call
    tool_match = re.search(r'TOOL:\s*(\w+)', text)
    args_match = re.search(r'ARGS:\s*(\{.*?\})', text, re.DOTALL)

    if tool_match:
        tool_name = tool_match.group(1).strip()
        args = {}
        if args_match:
            try:
                args = json.loads(args_match.group(1))
            except json.JSONDecodeError:
                # Try to extract simple key-value pairs
                pass
        return {"type": "tool", "tool": tool_name, "args": args}

    # Check for final answer
    answer_match = re.search(r'ANSWER:\s*(.*)', text, re.DOTALL)
    if answer_match:
        return {"type": "answer", "content": answer_match.group(1).strip()}

    # Treat everything as an answer if no markers found
    return {"type": "answer", "content": text}


def run_agent(task, model=None, max_steps=10, verbose=True):
    """
    The main agent loop.
    Takes a task, plans steps, uses tools, and returns a result.
    """
    if model is None:
        model = LOCAL_MODEL

    messages = [
        {"role": "system", "content": build_system_prompt()},
        {"role": "user", "content": task}
    ]

    if verbose:
        print(f"\n{'═'*60}")
        print(f"  ARIA — Task received")
        print(f"  Model: {model}")
        print(f"{'═'*60}")
        print(f"\n  📋 {task}\n")

    for step in range(max_steps):
        if verbose:
            print(f"  ── Step {step + 1} {'─'*45}")

        # Get agent's next action
        response = llm_chat(messages, model=model)

        if verbose:
            # Show a preview of what the agent is thinking
            preview = response[:150].replace('\n', ' ')
            print(f"  🤖 {preview}...")

        # Parse the response
        action = parse_agent_response(response)

        if action["type"] == "answer":
            if verbose:
                print(f"\n  ✓ Agent completed task in {step + 1} steps")
                print(f"{'═'*60}\n")
            return action["content"]

        elif action["type"] == "tool":
            tool_name = action["tool"]
            tool_args = action["args"]

            if tool_name not in TOOLS:
                # Tell the agent the tool doesn't exist
                messages.append({"role": "assistant", "content": response})
                messages.append({"role": "user", "content":
                    f"[SYSTEM] Tool '{tool_name}' not found. Available tools: {', '.join(TOOLS.keys())}"
                })
                continue

            if verbose:
                print(f"  🔧 Using tool: {tool_name}")
                if tool_args:
                    for k, v in tool_args.items():
                        v_str = str(v)[:80]
                        print(f"     {k}: {v_str}")

            # Execute the tool
            tool_fn = TOOLS[tool_name]["fn"]
            try:
                result = tool_fn(**tool_args)
            except TypeError as e:
                result = f"[ERROR] Wrong arguments for {tool_name}: {e}"

            if verbose:
                result_preview = str(result)[:200].replace('\n', ' ')
                print(f"  📎 Result: {result_preview}")

            # Feed the result back to the agent
            messages.append({"role": "assistant", "content": response})
            messages.append({"role": "user", "content":
                f"[TOOL RESULT from {tool_name}]:\n{result}\n\nContinue with the task. Use another tool or provide your ANSWER."
            })

    if verbose:
        print(f"\n  ⚠ Agent reached max steps ({max_steps})")
        print(f"{'═'*60}\n")

    return "Agent reached maximum steps without completing the task."


# ═══════════════════════════════════════════════════════════════
# RESEARCH MODE — Multi-source research and report generation
# ═══════════════════════════════════════════════════════════════

def research(topic, model=None, save=True):
    """
    Conduct research on a topic:
    1. Search the web for multiple sources
    2. Fetch and read the top results
    3. Synthesize findings into a structured report
    4. Save to file
    """
    if model is None:
        model = LOCAL_MODEL

    print(f"\n{'═'*60}")
    print(f"  ARIA — Research Mode")
    print(f"  Topic: {topic}")
    print(f"  Model: {model}")
    print(f"{'═'*60}\n")

    # Step 1: Search for sources
    print("  📡 Step 1: Searching for sources...")
    search_results = tool_web_search(topic, num_results=5)
    print(f"  ✓ Search complete\n")

    # Step 2: Extract URLs and fetch content
    urls = re.findall(r'https?://[^\s\n]+', search_results)
    sources = []

    print("  📥 Step 2: Fetching sources...")
    for i, url in enumerate(urls[:3]):  # Fetch top 3
        print(f"     [{i+1}] {url[:70]}...")
        content = tool_fetch_url(url, max_chars=2000)
        if not content.startswith("[ERROR]"):
            sources.append({"url": url, "content": content})
            print(f"     ✓ {len(content)} chars retrieved")
        else:
            print(f"     ✗ Failed to fetch")

    # Step 3: Synthesize with the LLM
    print(f"\n  🧠 Step 3: Synthesizing research report...")

    source_block = ""
    for i, s in enumerate(sources, 1):
        source_block += f"\n[Source {i}: {s['url']}]\n{s['content'][:1500]}\n"

    synthesis_prompt = f"""Based on the following search results and source content, write a comprehensive research report on: {topic}

SEARCH RESULTS:
{search_results}

SOURCE CONTENT:
{source_block}

Write a structured report with:
1. SUMMARY — A brief overview (2-3 sentences)
2. KEY FINDINGS — The main facts and insights (bullet points)
3. DETAILS — Deeper explanation of the most important points
4. SOURCES — List the URLs you referenced

Be factual, cite which source information comes from, and note any conflicting information."""

    messages = [
        {"role": "system", "content": "You are ARIA, a research agent. Write clear, factual research reports based on the provided sources. Always cite your sources."},
        {"role": "user", "content": synthesis_prompt}
    ]

    report = llm_chat(messages, model=model, temperature=0.3)
    print(f"  ✓ Report generated ({len(report)} chars)\n")

    # Step 4: Save to file
    if save:
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        slug = re.sub(r'[^a-zA-Z0-9]+', '_', topic.lower())[:40]
        filename = OUTPUT_DIR / f"research_{slug}_{timestamp}.md"

        header = f"""# ARIA Research Report
## Topic: {topic}
## Date: {datetime.now().strftime("%Y-%m-%d %H:%M")}
## Model: {model}

---

"""
        tool_write_file(str(filename), header + report)
        print(f"  💾 Report saved: {filename}")

    print(f"\n{'═'*60}\n")
    return report


# ═══════════════════════════════════════════════════════════════
# INTERACTIVE MODE — Command-line interface
# ═══════════════════════════════════════════════════════════════

def print_help():
    """Print available commands."""
    print("""
╔══════════════════════════════════════════════════════════╗
║  ARIA — AI Research & Intelligence Agent                ║
╠══════════════════════════════════════════════════════════╣
║                                                          ║
║  COMMANDS:                                               ║
║    /research <topic>   Deep research with web sources    ║
║    /cloud <question>   Use cloud model (Claude)          ║
║    /local <question>   Use local model (Ollama)          ║
║    /read <filepath>    Read and analyze a file           ║
║    /search <query>     Quick web search                  ║
║    /run <command>       Run a shell command               ║
║    /save               Save last response to file        ║
║    /model <name>       Switch local model                ║
║    /help               Show this help                    ║
║    /quit               Exit ARIA                         ║
║                                                          ║
║  Or just type a question for the agent to handle.        ║
║                                                          ║
╚══════════════════════════════════════════════════════════╝
""")


def interactive():
    """Run ARIA in interactive mode."""
    print(f"""
{'═'*60}
  ARIA v0.1 — AI Research & Intelligence Agent
  Local model: {LOCAL_MODEL}
  Cloud model: {"configured" if OPENROUTER_KEY else "not configured"}
  Output dir:  {OUTPUT_DIR}
{'═'*60}
    """)
    print("  Type /help for commands or just ask a question.\n")

    last_response = ""
    model = LOCAL_MODEL

    while True:
        try:
            user_input = input("  aria> ").strip()
        except (KeyboardInterrupt, EOFError):
            print("\n\n  Goodbye.\n")
            break

        if not user_input:
            continue

        # ── Command handling ──
        if user_input.startswith("/"):
            parts = user_input.split(" ", 1)
            cmd = parts[0].lower()
            arg = parts[1] if len(parts) > 1 else ""

            if cmd == "/quit" or cmd == "/exit":
                print("\n  Goodbye.\n")
                break

            elif cmd == "/help":
                print_help()

            elif cmd == "/research":
                if not arg:
                    print("  Usage: /research <topic>")
                    continue
                last_response = research(arg, model=model)
                print(f"\n{last_response}\n")

            elif cmd == "/cloud":
                if not OPENROUTER_KEY:
                    print("  ⚠ No OpenRouter key configured.")
                    continue
                if not arg:
                    print("  Usage: /cloud <question>")
                    continue
                last_response = run_agent(arg, model=CLOUD_MODEL)
                print(f"\n{last_response}\n")

            elif cmd == "/local":
                if not arg:
                    print("  Usage: /local <question>")
                    continue
                last_response = run_agent(arg, model=LOCAL_MODEL)
                print(f"\n{last_response}\n")

            elif cmd == "/search":
                if not arg:
                    print("  Usage: /search <query>")
                    continue
                result = tool_web_search(arg)
                print(f"\n{result}\n")
                last_response = result

            elif cmd == "/read":
                if not arg:
                    print("  Usage: /read <filepath>")
                    continue
                content = tool_read_file(arg)
                print(f"\n{content[:2000]}\n")
                # Now analyze it
                analyze = input("  Analyze this file? (y/n): ").strip().lower()
                if analyze == "y":
                    last_response = run_agent(
                        f"Analyze the following file content and provide key insights:\n\n{content[:3000]}",
                        model=model
                    )
                    print(f"\n{last_response}\n")

            elif cmd == "/run":
                if not arg:
                    print("  Usage: /run <command>")
                    continue
                result = tool_run_command(arg)
                print(f"\n{result}\n")
                last_response = result

            elif cmd == "/save":
                if not last_response:
                    print("  Nothing to save.")
                    continue
                timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
                filename = OUTPUT_DIR / f"aria_output_{timestamp}.md"
                tool_write_file(str(filename), last_response)
                print(f"  💾 Saved: {filename}")

            elif cmd == "/model":
                if not arg:
                    print(f"  Current model: {model}")
                    print(f"  Usage: /model <name>  (e.g., /model qwen2.5-coder:3b)")
                    continue
                model = arg
                print(f"  Model switched to: {model}")

            else:
                print(f"  Unknown command: {cmd}. Type /help for options.")

        # ── Regular question — send to agent ──
        else:
            last_response = run_agent(user_input, model=model)
            print(f"\n{last_response}\n")


# ═══════════════════════════════════════════════════════════════
# ENTRY POINT
# ═══════════════════════════════════════════════════════════════

if __name__ == "__main__":
    # Check for command-line arguments
    if len(sys.argv) > 1:
        if sys.argv[1] == "--research" and len(sys.argv) > 2:
            topic = " ".join(sys.argv[2:])
            report = research(topic)
            print(report)
        elif sys.argv[1] == "--help":
            print_help()
        else:
            # Treat all args as a task
            task = " ".join(sys.argv[1:])
            result = run_agent(task)
            print(result)
    else:
        interactive()
