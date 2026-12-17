#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { searchPixabay } from "./pixabay.js";

const searchProperties = {
  q: { type: "string", description: "Search text", maxLength: 100 },
  lang: { type: "string", description: "Language code", default: "en" },
  category: { type: "string", description: "Filter by category" },
  min_width: { type: "integer", description: "Minimum width", minimum: 0, default: 0 },
  min_height: { type: "integer", description: "Minimum height", minimum: 0, default: 0 },
  editors_choice: { type: "boolean", description: "Only Editor’s Choice results", default: false },
  safesearch: { type: "boolean", description: "Only results suitable for all ages", default: false },
  order: { type: "string", enum: ["popular", "latest"], default: "popular" },
  page: { type: "integer", description: "Page number", minimum: 1, default: 1 },
  per_page: { type: "integer", description: "Results per page", minimum: 3, maximum: 200, default: 20 },
};

type PixabayTool = Tool & { inputSchema: JsonSchemaType };

const idSchema: PixabayTool["inputSchema"] = {
  type: "object",
  properties: { id: { type: "string", description: "Pixabay ID", pattern: "\\S" } },
  required: ["id"],
  additionalProperties: false,
};

const imagesUrl = "https://pixabay.com/api/";
const videosUrl = "https://pixabay.com/api/videos/";
const tools: { tool: PixabayTool; endpoint: string }[] = [
  {
    endpoint: imagesUrl,
    tool: {
      name: "search_images",
      description: "Search for royalty-free images on Pixabay",
      inputSchema: {
        type: "object",
        properties: {
          ...searchProperties,
          image_type: { type: "string", enum: ["all", "photo", "illustration", "vector"], default: "all" },
          orientation: { type: "string", enum: ["all", "horizontal", "vertical"], default: "all" },
          colors: { type: "string", description: "Color filter (grayscale, red, blue, etc.)" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    endpoint: videosUrl,
    tool: {
      name: "search_videos",
      description: "Search for royalty-free videos on Pixabay",
      inputSchema: {
        type: "object",
        properties: {
          ...searchProperties,
          video_type: { type: "string", enum: ["all", "film", "animation"], default: "all" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    endpoint: imagesUrl,
    tool: { name: "get_image_by_id", description: "Retrieve an image by Pixabay ID", inputSchema: idSchema },
  },
  {
    endpoint: videosUrl,
    tool: { name: "get_video_by_id", description: "Retrieve a video by Pixabay ID", inputSchema: idSchema },
  },
];

const validator = new AjvJsonSchemaValidator();
const handlers = new Map(tools.map(({ tool, endpoint }) => [
  tool.name,
  { endpoint, validate: validator.getValidator<Record<string, string | number | boolean>>(tool.inputSchema) },
]));

const server = new Server(
  { name: "pixabay-mcp-server", version: "1.0.0" },
  { capabilities: { tools: {}, resources: {}, prompts: {} } },
);

function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(({ tool }) => tool) }));
server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [] }));
server.setRequestHandler(ListPromptsRequestSchema, () => ({ prompts: [] }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const handler = handlers.get(params.name);
  if (!handler) return toolError("Unknown Pixabay tool");

  const args = handler.validate(params.arguments ?? {});
  if (!args.valid) return toolError(`Invalid Pixabay arguments: ${args.errorMessage}`);

  const apiKey = process.env.PIXABAY_API_KEY;
  if (!apiKey) return toolError("Set the PIXABAY_API_KEY environment variable to use Pixabay");

  const url = new URL(handler.endpoint);
  for (const [name, value] of Object.entries(args.data)) {
    if (value !== "") url.searchParams.set(name, String(value));
  }
  url.searchParams.set("key", apiKey);
  url.searchParams.sort();

  try {
    return { content: [{ type: "text", text: await searchPixabay(url) }] };
  } catch (error) {
    return toolError(error instanceof Error ? error.message : "Pixabay request failed");
  }
});

try {
  await server.connect(new StdioServerTransport());
  console.error("Pixabay MCP Server running on stdio");
} catch {
  console.error("Could not start the Pixabay MCP server");
  process.exitCode = 1;
}
