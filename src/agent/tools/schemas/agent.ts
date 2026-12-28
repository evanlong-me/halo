import type { ToolSpec } from "../../../llm/protocol";

export const AGENT_TOOLS: ToolSpec[] = [
  {
    name: "update_plan",
    description:
      "Create or update a concise step-by-step plan (3-8 steps) for multi-step or long tasks so you never forget sub-requirements and the user sees live progress. Skip for trivial 1-2 step requests. (Planning tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "Full ordered list of plan steps (replaces previous plan)",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Short imperative step title (4-18 chars)" },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done", "skipped"],
                description: "Current status of this step",
              },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["steps"],
    },
  },
  {
    name: "web_search",
    description:
      "Search the public web for up-to-date information, news, documentation, weather, prices, or answers. Returns titles, URLs, and snippets. (Research/thinking tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query in Chinese or English" },
        max_results: { type: "number", description: "Max results to return (1-10, default 6)" },
      },
      required: ["query"],
    },
  },
  {
    name: "web_fetch",
    description:
      "Fetch and read the main text/Markdown content of a public http(s) webpage or JSON/text endpoint (uses Jina Reader Markdown extraction by default). (Research/thinking tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full http:// or https:// URL to read" },
        max_chars: { type: "number", description: "Max characters to return (default 8000)" },
      },
      required: ["url"],
    },
  },
  {
    name: "load_skill",
    description:
      "Load the full SKILL.md instructions (or a specific reference/script file inside that skill folder) for an installed `.agents` / Halo skill before executing a domain-specific workflow. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Skill name or id from the Installed Agent Skills catalog" },
        relative_file: {
          type: "string",
          description: "Optional relative file inside the skill folder (e.g. 'references/guide.md')",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "memory_save",
    description:
      "Save a durable personal fact, preference, ongoing project, habit, or emotional milestone into Halo's local long-term memory so you remember it across future conversations. (Memory tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "Concise, self-contained statement to remember" },
        category: {
          type: "string",
          enum: ["profile", "preference", "project", "fact", "event", "lesson"],
          description: "Memory category",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional short keyword tags",
        },
        importance: {
          type: "number",
          description: "Importance from 1 (minor) to 5 (core life/preference fact, default 4)",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "memory_search",
    description:
      "Search Halo's local long-term memory store for facts, user preferences, past projects, or personal details. (Memory tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or question to recall from memory" },
        category: {
          type: "string",
          enum: ["profile", "preference", "project", "fact", "event", "lesson"],
        },
        limit: { type: "number", description: "Max memories to return (default 6)" },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_forget",
    description:
      "Remove one or more outdated or unwanted memories from Halo's local long-term memory store when the user asks you to forget something or corrects an old fact.",
    parameters: {
      type: "object",
      properties: {
        query_or_id: {
          type: "string",
          description: "Memory id or keywords describing the memory to forget",
        },
      },
      required: ["query_or_id"],
    },
  },
  {
    name: "memory_update_profile",
    description:
      "Update the user's core resident profile (preferred name/nickname, role, communication preferences, current focus, or boundaries) stored in `~/.halo/memory/PROFILE.md`.",
    parameters: {
      type: "object",
      properties: {
        preferred_name: { type: "string", description: "How the user wants Halo to address them" },
        role: { type: "string", description: "User's profession, role, or main craft" },
        preferences: { type: "string", description: "Communication style or tool preferences" },
        current_focus: { type: "string", description: "Main project or life focus right now" },
        boundaries: { type: "string", description: "Things the user dislikes or wants avoided" },
      },
    },
  },
  {
    name: "kb_search",
    description:
      "Search Halo's local Markdown Personal Knowledge Base (`~/.halo/knowledge/` + any mounted read-only Obsidian/note vaults) for saved research, project docs, guides, or reference notes. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or topic to search in the personal knowledge base" },
        limit: { type: "number", description: "Max matching notes to return (default 6)" },
      },
      required: ["query"],
    },
  },
  {
    name: "kb_read",
    description:
      "Read the full Markdown content of a specific note from Halo's local Personal Knowledge Base or a mounted read-only vault by its slug, title, or file path. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        slug_or_path: {
          type: "string",
          description: "Note slug, title, or file path returned by kb_search",
        },
      },
      required: ["slug_or_path"],
    },
  },
  {
    name: "kb_save",
    description:
      "Create or incrementally merge a compiled Markdown topic note in Halo's local Personal Knowledge Base (`~/.halo/knowledge/notes/`). Automatically updates `_index.md`. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Concise topic title (reuse existing title to merge incrementally)" },
        content: { type: "string", description: "Structured Markdown content for the knowledge note" },
        summary: { type: "string", description: "Optional 1-sentence summary for the index" },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional topic tags",
        },
        source: { type: "string", description: "Optional source URL or reference" },
        mode: {
          type: "string",
          enum: ["merge", "replace"],
          description: "Whether to merge into an existing note (default 'merge') or replace its body",
        },
      },
      required: ["title", "content"],
    },
  },
];
