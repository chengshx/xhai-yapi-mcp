#!/usr/bin/env node
// xhai-yapi-mcp — 示例平台接口文档同步 YApi 的 MCP 服务与 CLI（created by 程少 (xhai)）
import { runCli } from "../src/cli.mjs";

await runCli(process.argv.slice(2));
