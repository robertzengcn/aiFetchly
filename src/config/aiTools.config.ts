import { ToolFunction } from "@/api/aiChatApi";
import { log } from "@/modules/Logger";
import { MCPToolService } from "@/service/MCPToolService";
import {
  isComputerUseToolingAvailable,
} from "@/service/computerUse/ComputerUseHostTools";
import {
  CONTACT_VERIFICATION_TOOL_DESCRIPTION,
  CONTACT_VERIFICATION_TOOL_PARAMETERS,
  EXTRACT_CONTACT_INFO_VERIFICATION_POSTCONDITION,
} from "@/schemas/contactVerification";

// Static tool functions
const STATIC_TOOL_FUNCTIONS: ToolFunction[] = [
  {
    type: "function",
    name: "scrape_urls_from_search_engine",
    description:
      "Scrape search result URLs from a supported engine (Google, Bing, or Yandex) using a query string. Returns titles, snippets, and URLs. This tool is for collecting URLs from a SERP, not for answering questions from page text.",
    parameters: {
      type: "object",
      properties: {
        search_engine: {
          type: "string",
          description: "Which search engine to scrape: google, bing, or yandex",
          enum: ["google", "bing", "yandex"],
        },
        query: {
          type: "string",
          description: "The search query to run on the selected engine",
        },
        num_results: {
          type: "number",
          description: "Number of search results to return (default: 10)",
          default: 10,
        },
        market: {
          type: "string",
          description:
            "Optional market/region for Bing (e.g. en-US, en-GB); ignored for other engines",
          default: "en-US",
        },
        show_browser: {
          type: "boolean",
          description:
            "Whether to show the browser window during scraping (default: false, headless)",
          default: false,
        },
      },
      required: ["search_engine", "query"],
    },
  },
  {
    type: "function",
    name: "extract_emails_from_urls",
    description:
      "Extract email addresses from url or web pages. Can parse HTML content or plain text to find email addresses.",
    parameters: {
      type: "object",
      properties: {
        urls: {
          type: "array",
          items: {
            type: "string",
          },
          description: "List of URLs to extract emails from",
        },
        content: {
          type: "string",
          description:
            "Raw HTML or text content to extract emails from (alternative to URLs)",
        },
        validate: {
          type: "boolean",
          description:
            "Whether to validate extracted email addresses (default: true)",
          default: true,
        },
      },
      required: [],
    },
  },
  {
    type: "function",
    name: "analyze_website",
    description:
      "Analyze a single website for business relevance. Use when the user wants to understand what business or industry a website represents, or how well it matches a client business. Scrapes the URL, then uses AI to return industry, match score, and reasoning. Results are not saved to the database. For multiple URLs use analyze_websites instead.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "The website URL to analyze (must be a valid HTTP/HTTPS URL).",
        },
        client_business: {
          type: "string",
          description:
            "Description of the client or target business to match against. The AI uses this to determine how relevant the website is to the business (match score and reasoning).",
        },
        temperature: {
          type: "number",
          description:
            "Temperature for AI analysis (0.0-1.0). Higher values make the analysis more creative. Default is 0.7.",
          default: 0.7,
          minimum: 0.0,
          maximum: 1.0,
        },
      },
      required: ["url", "client_business"],
    },
  },
  {
    type: "function",
    name: "analyze_website_batch",
    description:
      "Analyze multiple websites from search results for business relevance. Use when you have search result IDs and want to determine industry, match score, and reasoning against a client business. Scrapes each website and uses AI; results are saved to the database. For direct URLs without search results use analyze_websites or analyze_website.",
    parameters: {
      type: "object",
      properties: {
        result_ids: {
          type: "array",
          items: {
            type: "number",
          },
          description:
            "Array of search result IDs to analyze. Each ID should correspond to a search result that has a URL.",
        },
        client_business: {
          type: "string",
          description:
            "Description of the client business to match against. Used to determine how well each website matches the business (industry, match score, reasoning).",
        },
        temperature: {
          type: "number",
          description:
            "Temperature for AI analysis (0.0-1.0). Higher values make the analysis more creative. Default is 0.7.",
          default: 0.7,
          minimum: 0.0,
          maximum: 1.0,
        },
      },
      required: ["result_ids", "client_business"],
    },
  },
  {
    type: "function",
    name: "analyze_websites",
    description:
      "Analyze multiple websites from URLs for business relevance. Use when you have a list of URLs and want to determine industry, match score, and reasoning against a client business. Scrapes each URL and uses AI; results are NOT saved to the database. For a single URL use analyze_website for convenience.",
    parameters: {
      type: "object",
      properties: {
        urls: {
          type: "array",
          items: {
            type: "string",
          },
          description:
            "Array of website URLs to analyze. Each URL should be a valid HTTP/HTTPS URL.",
        },
        client_business: {
          type: "string",
          description:
            "Description of the client business to match against. Used to determine how well each website matches the business (industry, match score, reasoning).",
        },
        temperature: {
          type: "number",
          description:
            "Temperature for AI analysis (0.0-1.0). Higher values make the analysis more creative. Default is 0.7.",
          default: 0.7,
          minimum: 0.0,
          maximum: 1.0,
        },
      },
      required: ["urls", "client_business"],
    },
  },
  {
    type: "function",
    name: "read_url_content",
    description:
      "Fetch the full content of a web page by URL and return it as markdown. Use this to read page content after obtaining URLs from search tools (e.g. scrape_urls_from_search_engine). Not for discovering URLs—use search tools first to get URLs, then call this to read specific pages.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "The page URL to read (must be a valid HTTP/HTTPS URL).",
        },
        max_length: {
          type: "number",
          description:
            "Optional maximum characters of markdown to return. Use when only an overview is needed to avoid token limits.",
          default: 80000,
        },
      },
      required: ["url"],
    },
  },
  {
    type: "function",
    name: "generate_keywords",
    description:
      "Generate related or expanded keywords from seed keywords using AI. Use this when the user wants keyword ideas for SEO, advertising, or content topics. Returns a list of generated keywords.",
    parameters: {
      type: "object",
      properties: {
        seed_keywords: {
          type: "array",
          items: { type: "string" },
          description:
            'One or more seed keywords or topics to expand (e.g., ["cloud storage", "file sharing"])',
        },
        num_keywords: {
          type: "number",
          description:
            "Maximum number of keywords to generate per seed (default: 15)",
          default: 15,
        },
        keyword_type: {
          type: "string",
          description:
            'Type of keywords to generate: "seo" for search optimization, or other supported types (default: "seo")',
          default: "seo",
        },
      },
      required: ["seed_keywords"],
    },
  },
  {
    type: "function",
    name: "extract_contact_info",
    description:
      "Extract contact information (emails, phones, address, social links) from one or more website URLs. Uses AI-assisted discovery and regex fallback. Call this when the user wants to find contact details for given website URLs. " +
      "IMPORTANT: To avoid timeouts, call this tool in SMALL BATCHES of about 5 URLs or fewer per call; for a larger URL list, make multiple sequential calls instead of one large call. If a batch times out, contacts already collected are returned with partial: true — retry the remaining URLs in a smaller batch. " +
      EXTRACT_CONTACT_INFO_VERIFICATION_POSTCONDITION,
    parameters: {
      type: "object",
      properties: {
        urls: {
          type: "array",
          items: { type: "string" },
          description:
            'List of website URLs to extract contact information from (e.g., ["https://example.com", "https://company.com/contact"])',
        },
      },
      required: ["urls"],
    },
  },
  {
    type: "function",
    name: "verify_contact_info",
    description: CONTACT_VERIFICATION_TOOL_DESCRIPTION,
    parameters: CONTACT_VERIFICATION_TOOL_PARAMETERS,
  },
];

/**
 * Computer Use public tool surface (design §3.1; plugin `plugin/tools.md`).
 * Host tools: opaque target handles only, never raw backend tools. Advertised
 * only when the host surface is installed on a supported platform.
 */
export const COMPUTER_USE_TOOL_FUNCTIONS: ToolFunction[] = [
  computerUseTool("computer_capabilities", "Report the Computer Use backend, protocol, supported actions, permissions, grounder state and display support. Call before starting a session.", {
    type: "object",
    properties: {},
    additionalProperties: false,
  }, []),
  computerUseTool("computer_start_session", "Start a Computer Use session on a user-selected target window. The host takes the desktop lease first.", {
    type: "object",
    properties: {
      target_window_id: { type: "string", description: "Window id the user selected." },
      purpose: { type: "string", description: "Short purpose shown to the user." },
    },
    required: ["target_window_id"],
    additionalProperties: false,
  }, ["target_window_id"]),
  computerUseTool("computer_observe", "Capture a bounded accessibility observation of the session's target window. Returns an observation id and structured state, never raw coordinates.", {
    type: "object",
    properties: { session_id: { type: "string", description: "Session id from computer_start_session." } },
    required: ["session_id"],
    additionalProperties: false,
  }, ["session_id"]),
  computerUseTool("computer_find", "Locate a described control in the CURRENT observation and get an opaque target handle (accessibility-first; vision fallback when available).", {
    type: "object",
    properties: {
      session_id: { type: "string" },
      observation_id: { type: "string", description: "Observation id the control must be found in." },
      target_description: { type: "string", description: "Accessible name or description of the control." },
    },
    required: ["session_id", "observation_id", "target_description"],
    additionalProperties: false,
  }, ["session_id", "observation_id", "target_description"]),
  computerUseTool("computer_act", "Dispatch one typed action through an opaque target handle. Returns dispatched / failed / uncertain with verification evidence and a post-observation reference. Never retry an uncertain outcome automatically.", {
    type: "object",
    properties: {
      session_id: { type: "string" },
      target_handle: { type: "string", description: "Opaque handle from computer_find." },
      observation_id: { type: "string" },
      action: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["click", "double_click", "right_click", "move_pointer", "drag", "type_text", "key", "hotkey", "scroll"] },
          text: { type: "string", description: "For type_text." },
          key: { type: "string", description: "For key/hotkey." },
          modifiers: { type: "array", items: { type: "string" }, description: "Hotkey modifiers, e.g. [Ctrl, Shift]." },
          button: { type: "string", enum: ["left", "middle", "right"] },
          direction: { type: "string", enum: ["up", "down", "left", "right"], description: "For scroll." },
          amount: { type: "integer", minimum: 1, maximum: 10, description: "Scroll units." },
          to_handle: { type: "string", description: "Destination handle; required for drag." },
        },
        required: ["kind"],
        additionalProperties: false,
      },
      action_id: { type: "string", description: "Caller-chosen id for this action." },
    },
    required: ["session_id", "target_handle", "observation_id", "action", "action_id"],
    additionalProperties: false,
  }, ["session_id", "target_handle", "observation_id", "action", "action_id"]),
  computerUseTool("computer_verify", "Check the target window against an expected state using a fresh observation. Returns satisfied / unsatisfied / unknown with evidence.", {
    type: "object",
    properties: {
      session_id: { type: "string" },
      expected_state: { type: "string", description: "Expected visible state, e.g. a cell value or label text." },
      observation_id: { type: "string", description: "Optional observation the expectation refers to." },
    },
    required: ["session_id", "expected_state"],
    additionalProperties: false,
  }, ["session_id", "expected_state"]),
  computerUseTool("computer_request_handoff", "Revoke automatic input until a trusted resume (sign-in, credentials, challenges, uncertain state).", {
    type: "object",
    properties: { session_id: { type: "string" }, reason: { type: "string" } },
    required: ["session_id", "reason"],
    additionalProperties: false,
  }, ["session_id", "reason"]),
  computerUseTool("computer_resume_after_handoff", "Resume after the user handled the handoff. The host requires a fresh observation before any input.", {
    type: "object",
    properties: { session_id: { type: "string" } },
    required: ["session_id"],
    additionalProperties: false,
  }, ["session_id"]),
  computerUseTool("computer_stop_session", "Stop the session: idempotent cancellation and release of the desktop lease.", {
    type: "object",
    properties: { session_id: { type: "string" } },
    required: ["session_id"],
    additionalProperties: false,
  }, ["session_id"]),
];

function computerUseTool(
  name: string,
  description: string,
  parameters: ToolFunction["parameters"],
  required: readonly string[]
): ToolFunction {
  return { type: "function" as const, name, description, parameters: { ...parameters, required: [...required] } as ToolFunction["parameters"] };
}

/**
 * Get all available tool functions including MCP tools
 * This function dynamically loads MCP tools from the database
 */
export async function getAvailableToolFunctions(): Promise<ToolFunction[]> {
  const staticTools = [
    ...STATIC_TOOL_FUNCTIONS,
    // Computer Use tools are advertised only when the host surface is
    // installed on a supported platform (T01b).
    ...(isComputerUseToolingAvailable() ? COMPUTER_USE_TOOL_FUNCTIONS : []),
  ];

  try {
    const mcpService = new MCPToolService();
    const mcpTools = await mcpService.getEnabledMCPToolsAsFunctions();
    return [...staticTools, ...mcpTools];
  } catch (error) {
    log.error("Failed to load MCP tools:", error);
    // Return static tools if MCP tools fail to load
    return staticTools;
  }
}

/**
 * Legacy export for backward compatibility
 * @deprecated Use getAvailableToolFunctions() instead
 */
export const AVAILABLE_TOOL_FUNCTIONS: ToolFunction[] = STATIC_TOOL_FUNCTIONS;
