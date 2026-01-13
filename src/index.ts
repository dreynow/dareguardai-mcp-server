#!/usr/bin/env node
/**
 * DareGuardAI MCP Server - Thin Client
 *
 * This is a lightweight MCP server that proxies requests to the DareGuardAI
 * compliance gateway. All intelligence resides server-side.
 *
 * Usage:
 *   npx @dareguard/mcp-server --api-key YOUR_API_KEY
 *
 * Environment Variables:
 *   DAREGUARD_API_KEY    - Your DareGuardAI API key
 *   DAREGUARD_ENDPOINT   - Custom endpoint (default: https://api.dareguard.ai)
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    CallToolRequestSchema,
    ListToolsRequestSchema,
    ListResourcesRequestSchema,
    ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// Configuration
const API_KEY = process.env.DAREGUARD_API_KEY || "";
const ENDPOINT = process.env.DAREGUARD_ENDPOINT || "https://api.dareguard.ai";

// Tool definitions (schema only - no logic)
const TOOLS = [
    {
        name: "check_compliance",
        description:
            "Check if AI-generated content complies with enterprise policies. Returns pass/block decision and auto-corrections.",
        inputSchema: {
            type: "object",
            properties: {
                text: {
                    type: "string",
                    description: "The message content to check for compliance",
                },
                industry: {
                    type: "string",
                    enum: ["finance", "healthcare", "ecommerce", "legal", "hr"],
                    description: "Target industry for policy evaluation",
                    default: "finance",
                },
                jurisdiction: {
                    type: "string",
                    description: "Jurisdiction code (e.g., UK, EU, US)",
                    default: "UK",
                },
                mode: {
                    type: "string",
                    enum: ["enforce", "suggest"],
                    description: "Enforce blocks violations, suggest only warns",
                    default: "enforce",
                },
            },
            required: ["text"],
        },
    },
    {
        name: "list_policies",
        description: "List all active compliance policies for your organization.",
        inputSchema: {
            type: "object",
            properties: {
                industry: {
                    type: "string",
                    description: "Filter policies by industry",
                },
            },
        },
    },
    {
        name: "explain_policy",
        description: "Get detailed information about a specific compliance policy.",
        inputSchema: {
            type: "object",
            properties: {
                policy_id: {
                    type: "string",
                    description: "The policy ID (e.g., FIN_UK_001)",
                },
            },
            required: ["policy_id"],
        },
    },
];

// Resources (read-only data from the server)
const RESOURCES = [
    {
        uri: "dareguard://health",
        name: "Server Health",
        description: "Current DareGuardAI service health status",
        mimeType: "application/json",
    },
    {
        uri: "dareguard://usage",
        name: "API Usage",
        description: "Your current API usage and quota",
        mimeType: "application/json",
    },
];

/**
 * Make an authenticated request to the DareGuardAI API
 */
async function apiRequest(
    path: string,
    method: string = "GET",
    body?: unknown
): Promise<unknown> {
    const url = `${ENDPOINT}${path}`;

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
        "User-Agent": "dareguard-mcp/1.0.0",
    };

    const response = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
        const error = await response.text();
        throw new Error(`DareGuardAI API error (${response.status}): ${error}`);
    }

    return response.json();
}

/**
 * Initialize and run the MCP server
 */
async function main() {
    // Validate API key
    if (!API_KEY) {
        console.error("Error: DAREGUARD_API_KEY environment variable is required");
        console.error("Get your API key at https://app.dareguard.ai/settings/api");
        process.exit(1);
    }

    const server = new Server(
        {
            name: "dareguard-mcp",
            version: "1.0.0",
        },
        {
            capabilities: {
                tools: {},
                resources: {},
            },
        }
    );

    // Handle tool listing
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: TOOLS,
    }));

    // Handle tool execution - proxy to DareGuardAI API
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
        const { name, arguments: args } = request.params;

        try {
            switch (name) {
                case "check_compliance": {
                    const result = await apiRequest("/api/v1/check", "POST", {
                        schema_version: "v1",
                        message_id: crypto.randomUUID(),
                        timestamp: new Date().toISOString(),
                        agent: {
                            agent_id: "mcp-client",
                            agent_type: "chatbot",
                            vendor: "MCP",
                        },
                        context: {
                            industry: args?.industry || "finance",
                            jurisdiction: [args?.jurisdiction || "UK"],
                            channel: "chat",
                            audience: "customer",
                            language: "en",
                        },
                        content: {
                            text: args?.text || "",
                            format: "plain",
                            attachments: [],
                        },
                        mode: args?.mode || "enforce",
                    });

                    return {
                        content: [
                            {
                                type: "text",
                                text: formatComplianceResult(result),
                            },
                        ],
                    };
                }

                case "list_policies": {
                    const result = await apiRequest(
                        `/api/v1/policies${args?.industry ? `?industry=${args.industry}` : ""}`
                    );
                    return {
                        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                    };
                }

                case "explain_policy": {
                    const result = await apiRequest(
                        `/api/v1/policies/${args?.policy_id}`
                    );
                    return {
                        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                    };
                }

                default:
                    throw new Error(`Unknown tool: ${name}`);
            }
        } catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: `Error: ${error instanceof Error ? error.message : String(error)}`,
                    },
                ],
                isError: true,
            };
        }
    });

    // Handle resource listing
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
        resources: RESOURCES,
    }));

    // Handle resource reading
    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
        const { uri } = request.params;

        try {
            if (uri === "dareguard://health") {
                const result = await apiRequest("/health");
                return {
                    contents: [
                        {
                            uri,
                            mimeType: "application/json",
                            text: JSON.stringify(result, null, 2),
                        },
                    ],
                };
            }

            if (uri === "dareguard://usage") {
                const result = await apiRequest("/api/v1/usage");
                return {
                    contents: [
                        {
                            uri,
                            mimeType: "application/json",
                            text: JSON.stringify(result, null, 2),
                        },
                    ],
                };
            }

            throw new Error(`Unknown resource: ${uri}`);
        } catch (error) {
            throw new Error(
                `Failed to read resource: ${error instanceof Error ? error.message : String(error)}`
            );
        }
    });

    // Connect via stdio transport
    const transport = new StdioServerTransport();
    await server.connect(transport);

    console.error("DareGuardAI MCP Server running...");
}

/**
 * Format compliance check result for display
 */
function formatComplianceResult(result: unknown): string {
    const r = result as {
        decision: string;
        corrected_content?: string;
        violations?: Array<{
            policy_id: string;
            description: string;
            suggestion?: string;
        }>;
        processing_time_ms?: number;
    };

    let output = `**Decision:** ${r.decision?.toUpperCase() || "UNKNOWN"}\n`;

    if (r.corrected_content) {
        output += `\n**Corrected Content:**\n${r.corrected_content}\n`;
    }

    if (r.violations && r.violations.length > 0) {
        output += "\n**Violations:**\n";
        for (const v of r.violations) {
            output += `- [${v.policy_id}] ${v.description}\n`;
            if (v.suggestion) {
                output += `  *Suggestion: ${v.suggestion}*\n`;
            }
        }
    }

    if (r.processing_time_ms) {
        output += `\n_Processed in ${r.processing_time_ms}ms_`;
    }

    return output;
}

// Run
main().catch((error) => {
    console.error("Fatal error:", error);
    process.exit(1);
});
