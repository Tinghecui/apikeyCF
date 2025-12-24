# LLM API Key Fallback - Cloudflare Worker 项目

## 项目概述

这是一个 Cloudflare Worker 项目，实现 **双层 API Key 降级策略**：
- 优先使用 Worker 配置的 API Key 请求上游 API
- 如果失败（非 2xx），自动降级使用客户端原始 Key 重试
- 简化版本：无重试机制、无 KV 日志，专注核心降级功能

---

## 核心功能

### 1. API Key 降级策略
```
客户端请求 → Worker (HTTPS)
    ↓
【第一次尝试】使用配置的 FALLBACK_API_KEY
    ↓
请求上游 API (HTTP): http://crs.deepmanufactory.com/api/v1/chat/completions
    ↓
成功 (2xx) ？
    ├─ 是 → 返回结果
    └─ 否 → 【第二次尝试】使用客户端原始 Key → 返回结果
```

### 2. 适用场景
- **成本优化**：优先使用企业 Key（有折扣），失败后用个人 Key
- **额度保护**：配置的 Key 超限后，自动切换到用户自己的 Key
- **灵活降级**：配置的 Key 认证失败时，不影响客户端正常请求

### 3. 日志记录
所有日志通过 `console.log` 输出，在 Cloudflare Dashboard → Workers → Logs 查看。

| type | 含义 |
|------|------|
| `REQUEST_START` | 请求开始 |
| `FETCH_ATTEMPT` | 发起请求尝试（记录使用的 Key 类型） |
| `PRIMARY_KEY_SUCCESS` | 配置的 Key 成功 |
| `PRIMARY_KEY_FAILED` | 配置的 Key 失败，准备降级 |
| `FALLBACK_KEY_USED` | 使用客户端 Key |
| `FATAL_ERROR` | 网络错误或其他异常 |

---

## 配置说明

### 环境变量（wrangler.toml）
```toml
[vars]
TARGET_HOST = "crs.deepmanufactory.com"  # CRS API 地址
PATH_PREFIX = "/api"  # API 路径前缀
USE_HTTPS = "false"  # 使用 HTTP 而不是 HTTPS
```

**重要说明：**
- `TARGET_HOST`: CRS API 的域名（来自 http://crs.deepmanufactory.com）
- `PATH_PREFIX`: 所有请求会在路径前加上 `/api`，如 `/v1/chat/completions` → `/api/v1/chat/completions`
- `USE_HTTPS`: 设置为 `"false"` 使用 HTTP 协议（CRS API 目前只支持 HTTP）

### 自定义域名配置
```toml
routes = [
  { pattern = "api-fallback.cthlwy.social/*", zone_name = "cthlwy.social" }
]
```

### Worker Secrets（加密存储）
**部署后需要手动设置：**
```bash
source .env && wrangler secret put FALLBACK_API_KEY
# 输入: cr_4cfc8c960ca1d40ee098a7353b3b3a067e42f9a6776c32e5ea8ed987946f5c72
```

**修改 Secret：**
```bash
# 重新运行上述命令即可覆盖
source .env && wrangler secret put FALLBACK_API_KEY
```

**查看已设置的 Secrets：**
```bash
source .env && wrangler secret list
```

---

## 部署流程

### 1. 初次部署
```bash
# 进入项目目录
cd ~/Desktop/boomreal/llm-key-fallback

# 安装依赖
npm install

# 部署到 Cloudflare
source .env && npm run deploy

# 设置 API Key（重要！）
source .env && wrangler secret put FALLBACK_API_KEY
# 输入: cr_4cfc8c960ca1d40ee098a7353b3b3a067e42f9a6776c32e5ea8ed987946f5c72
```

### 2. 在 Cloudflare Dashboard 添加路由
1. 访问 https://dash.cloudflare.com
2. 进入域名 **cthlwy.social** → DNS → Records
3. 确认 `api-fallback` 的 A 记录存在（Proxied 模式）
4. 进入 **Workers Routes**
5. 点击 "Add route"
   - Route: `api-fallback.cthlwy.social/*`
   - Worker: `llm-key-fallback`
   - Environment: Production

### 3. 后续更新代码
```bash
# 修改代码后，直接部署
cd ~/Desktop/boomreal/llm-key-fallback
source .env && npm run deploy
```

### 4. 修改配置
```bash
# 修改 TARGET_HOST/PATH_PREFIX：编辑 wrangler.toml 后重新部署
source .env && npm run deploy

# 修改 FALLBACK_API_KEY：重新设置 Secret
source .env && wrangler secret put FALLBACK_API_KEY
```

---

## 使用示例

### 客户端请求示例（OpenAI 格式）
```bash
curl -X POST https://api-fallback.cthlwy.social/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-客户端的Key" \
  -d '{
    "model": "claude-opus-4-5-20251101",
    "messages": [{"role": "user", "content": "Hello"}],
    "max_tokens": 100
  }'
```

### 处理流程详解

**步骤 1：客户端请求**
```
HTTPS → https://api-fallback.cthlwy.social/v1/chat/completions
Authorization: Bearer sk-客户端的Key
```

**步骤 2：Worker 第一次尝试（使用配置的 Key）**
```
HTTP → http://crs.deepmanufactory.com/api/v1/chat/completions
Authorization: Bearer cr_4cfc8c960ca1d40ee098a7353b3b3a067e42f9a6776c32e5ea8ed987946f5c72
```

**步骤 3：如果失败，第二次尝试（使用客户端原始 Key）**
```
HTTP → http://crs.deepmanufactory.com/api/v1/chat/completions
Authorization: Bearer sk-客户端的Key
```

**步骤 4：返回响应给客户端**
```json
{
  "id": "chatcmpl-xxx",
  "object": "chat.completion",
  "created": 1766483025,
  "model": "claude-opus-4-5-20251101",
  "choices": [...],
  "usage": {...}
}
```

---

## 查看日志

### 实时日志（本地）
```bash
cd ~/Desktop/boomreal/llm-key-fallback
source .env && npm run tail
```

### Dashboard 查看（推荐）
1. 访问 https://dash.cloudflare.com
2. 进入 Workers & Pages → llm-key-fallback → Logs
3. 查看实时日志流

### 日志示例
```json
{"type":"REQUEST_START","requestId":"xxx","method":"POST","url":"https://api-fallback.cthlwy.social/v1/chat/completions"}
{"type":"FETCH_ATTEMPT","requestId":"xxx","keyType":"PRIMARY","targetHost":"crs.deepmanufactory.com","hasApiKey":true}
{"type":"PRIMARY_KEY_SUCCESS","requestId":"xxx","status":200,"duration":1523}
```

如果配置的 Key 失败：
```json
{"type":"PRIMARY_KEY_FAILED","requestId":"xxx","primaryStatus":401}
{"type":"FETCH_ATTEMPT","requestId":"xxx","keyType":"FALLBACK","targetHost":"crs.deepmanufactory.com"}
{"type":"FALLBACK_KEY_USED","requestId":"xxx","status":200,"duration":2156}
```

---

## 安全注意事项

1. **Secret 保护**：`FALLBACK_API_KEY` 使用 Cloudflare Secrets 加密存储
2. **日志脱敏**：日志中不记录完整的 API Key，仅记录 `hasApiKey: true/false`
3. **Git 安全**：`.env` 已在 `.gitignore` 中，不会被提交
4. **HTTPS 终端**：客户端到 Worker 使用 HTTPS，Worker 到上游使用 HTTP（上游限制）

---

## 常见问题

### Q1: 为什么要用 HTTP 而不是 HTTPS？
CRS API (`crs.deepmanufactory.com`) 目前只支持 HTTP 协议。Worker 会处理：
- 客户端 → Worker：HTTPS（安全）
- Worker → 上游 API：HTTP（上游限制）

### Q2: 如何测试配置的 Key 是否生效？
查看日志，如果看到 `PRIMARY_KEY_SUCCESS`，说明配置的 Key 正常工作。
```bash
source .env && wrangler tail
```

### Q3: 配置的 Key 失效了怎么办？
所有请求会自动降级到客户端 Key，不影响服务可用性。只需及时更新 Secret：
```bash
source .env && wrangler secret put FALLBACK_API_KEY
```

### Q4: 路径是如何转换的？
客户端请求路径会自动添加 `/api` 前缀：
- 客户端：`/v1/chat/completions`
- 上游：`/api/v1/chat/completions`

### Q5: 支持哪些 API 端点？
理论上支持所有 OpenAI 兼容的端点：
- `/v1/chat/completions` → `/api/v1/chat/completions`
- `/v1/models` → `/api/v1/models`
- `/v1/embeddings` → `/api/v1/embeddings`

---

## 项目文件结构

```
llm-key-fallback/
├── src/
│   └── index.js          # Worker 主代码（约 145 行）
├── wrangler.toml         # Cloudflare 配置
├── package.json          # npm 脚本
├── .env                  # Cloudflare API Token（本地开发）
├── .gitignore            # Git 忽略文件
└── CLAUDE.md            # 本文件 - 项目文档
```

---

## 与 llm-proxy 项目的区别

| 特性 | llm-proxy（转发代理） | llm-key-fallback（Key 降级） |
|------|---------------------|---------------------------|
| 核心功能 | 转发请求 + 重试 | Key 降级策略 |
| 重试机制 | 10 次，最长 6 分钟 | 无重试，仅 1 次降级 |
| KV 存储 | 记录错误到 KV | 无 KV |
| Key 策略 | 透传客户端 Key | 优先配置 Key，失败降级 |
| 目标 API | anyrouter.top (HTTPS) | crs.deepmanufactory.com (HTTP) |
| 路径转换 | 无 | 添加 /api 前缀 |
| 适用场景 | 提高请求成功率 | 成本优化 + 额度保护 |
| 代码行数 | ~200 行 | ~145 行 |

---

## 技术细节

### Authorization Header 处理
```javascript
// 自动添加 Bearer 前缀（如果没有）
if (apiKey.startsWith("Bearer ") || apiKey.startsWith("bearer ")) {
  headers.set("Authorization", apiKey)
} else {
  headers.set("Authorization", `Bearer ${apiKey}`)
}
```

### 协议切换
```javascript
// 根据 USE_HTTPS 环境变量决定协议
targetUrl.protocol = useHttps ? "https:" : "http:"
```

### 路径前缀添加
```javascript
// 在原始路径前添加 PATH_PREFIX
if (pathPrefix) {
  targetUrl.pathname = pathPrefix + targetUrl.pathname
}
// 例如：/v1/chat/completions → /api/v1/chat/completions
```

---

## 部署信息

- **Worker URL**: https://llm-key-fallback.tinghe66.workers.dev
- **自定义域名**: https://api-fallback.cthlwy.social
- **当前版本**: f735fad2-921d-46c8-bab1-88e702d99d8b
- **目标 API**: http://crs.deepmanufactory.com/api
- **配置的 Key**: cr_4cfc8c960ca1d40ee098a7353b3b3a067e42f9a6776c32e5ea8ed987946f5c72

---

## 更新历史

### 2025-12-23

#### 初始创建
1. 创建项目结构
2. 实现核心 Key 降级逻辑
3. 配置环境变量和 Secrets
4. 编写项目文档

#### 配置调试
5. 初始配置：TARGET_HOST = "anyrouter.top"（HTTPS）
6. 发现问题：anyrouter.top 实际是 CRS API 的错误配置
7. 更正为：TARGET_HOST = "crs.deepmanufactory.com"
8. 添加路径前缀：PATH_PREFIX = "/api"

#### 协议修复
9. 发现问题：521 错误，源站无法连接
10. 测试发现：CRS API 使用 HTTP 协议，不支持 HTTPS
11. 添加配置：USE_HTTPS = "false"
12. 修改代码：支持动态切换 HTTP/HTTPS 协议
13. 测试成功：http://crs.deepmanufactory.com/api/v1/chat/completions 返回 200

#### 域名配置
14. 添加自定义域名：api-fallback.cthlwy.social
15. 在 Cloudflare Dashboard 配置 DNS 和 Workers Routes
16. 部署完成，项目正常运行

#### 最终配置
- 目标 API：http://crs.deepmanufactory.com
- 路径前缀：/api
- 协议：HTTP
- 域名：api-fallback.cthlwy.social
- 备用 Key：cr_4cfc...（已加密存储）
