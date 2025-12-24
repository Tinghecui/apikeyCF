// ============================================
// Cloudflare Worker: LLM API Key Fallback
// ============================================
// 功能：优先使用主上游 + 配置的 Key，失败后降级到备用上游 + 客户端 Key

export default {
  async fetch(request, env, ctx) {
    const requestId = crypto.randomUUID()
    const startTime = Date.now()

    // 日志：请求开始
    console.log(JSON.stringify({
      type: "REQUEST_START",
      requestId,
      method: request.method,
      url: request.url,
      timestamp: new Date().toISOString()
    }))

    // 提取客户端原始的 Authorization header
    const originalAuth = request.headers.get("Authorization")

    // 预先读取 body，避免重试时 stream 已被消费
    let requestBody = null
    if (request.method !== "GET" && request.method !== "HEAD") {
      requestBody = await request.arrayBuffer()
    }

    try {
      // 【第一次尝试】主上游 + 配置的 API Key
      let response = await fetchWithKey(
        request,
        requestBody,
        env.PRIMARY_API_KEY,
        env.PRIMARY_HOST,
        env.PRIMARY_PORT || "",
        env.PRIMARY_PATH_PREFIX || "",
        env.PRIMARY_USE_HTTPS !== "false",
        requestId,
        "PRIMARY"
      )

      // 如果成功（2xx），直接返回
      if (response.status >= 200 && response.status < 300) {
        console.log(JSON.stringify({
          type: "PRIMARY_SUCCESS",
          requestId,
          status: response.status,
          host: env.PRIMARY_HOST,
          duration: Date.now() - startTime
        }))

        // 检测 SSE 响应并包装
        if (isSSEResponse(response)) {
          console.log(JSON.stringify({
            type: "SSE_RESPONSE_DETECTED",
            requestId,
            keyType: "PRIMARY"
          }))
          return wrapSSEStreamWithHeartbeat(response, env, requestId)
        }

        return response
      }

      // 【第二次尝试】备用上游 + 客户端原始 Key
      console.log(JSON.stringify({
        type: "PRIMARY_FAILED",
        requestId,
        primaryStatus: response.status,
        primaryHost: env.PRIMARY_HOST,
        message: "Falling back to secondary upstream with client key"
      }))

      response = await fetchWithKey(
        request,
        requestBody,
        originalAuth,
        env.FALLBACK_HOST,
        env.FALLBACK_PORT || "",
        env.FALLBACK_PATH_PREFIX || "",
        env.FALLBACK_USE_HTTPS !== "false",
        requestId,
        "FALLBACK"
      )

      console.log(JSON.stringify({
        type: "FALLBACK_USED",
        requestId,
        status: response.status,
        host: env.FALLBACK_HOST,
        duration: Date.now() - startTime
      }))

      // 检测 SSE 响应并包装
      if (isSSEResponse(response)) {
        console.log(JSON.stringify({
          type: "SSE_RESPONSE_DETECTED",
          requestId,
          keyType: "FALLBACK"
        }))
        return wrapSSEStreamWithHeartbeat(response, env, requestId)
      }

      return response

    } catch (error) {
      // 网络错误或其他异常
      console.log(JSON.stringify({
        type: "FATAL_ERROR",
        requestId,
        error: error.message,
        duration: Date.now() - startTime
      }))

      return new Response(JSON.stringify({
        error: {
          message: "Internal server error",
          type: "api_error",
          code: 500
        }
      }), {
        status: 500,
        headers: { "Content-Type": "application/json" }
      })
    }
  }
}

// 使用指定的 API Key 发起请求
async function fetchWithKey(request, requestBody, apiKey, targetHost, targetPort, pathPrefix, useHttps, requestId, keyType) {
  const incomingUrl = new URL(request.url)
  const targetUrl = new URL(request.url)

  targetUrl.hostname = targetHost
  targetUrl.port = targetPort || ""
  targetUrl.protocol = useHttps ? "https:" : "http:"

  // 添加路径前缀（如 /api）
  if (pathPrefix) {
    targetUrl.pathname = pathPrefix + targetUrl.pathname
  }

  const headers = new Headers(request.headers)
  headers.set("host", targetHost)
  headers.set("x-forwarded-host", incomingUrl.hostname)
  headers.set("x-forwarded-proto", "https")

  // 替换 Authorization header
  if (apiKey) {
    // 如果 apiKey 已经包含 Bearer/bearer 前缀，直接使用
    // 否则添加 Bearer 前缀（适配大多数 LLM API）
    if (apiKey.startsWith("Bearer ") || apiKey.startsWith("bearer ")) {
      headers.set("Authorization", apiKey)
    } else {
      headers.set("Authorization", `Bearer ${apiKey}`)
    }
  }

  console.log(JSON.stringify({
    type: "FETCH_ATTEMPT",
    requestId,
    keyType,
    targetHost,
    path: targetUrl.pathname,
    hasApiKey: !!apiKey,
    keyPrefix: apiKey ? apiKey.substring(0, 10) : null
  }))

  return fetch(new Request(targetUrl.toString(), {
    method: request.method,
    headers,
    body: requestBody,
    redirect: "manual"
  }))
}

// 检测是否为 SSE 响应
function isSSEResponse(response) {
  const contentType = response.headers.get('content-type') || ''
  return contentType.includes('text/event-stream')
}

// SSE 流包装器：智能心跳（仅在上游响应慢时发送）
function wrapSSEStreamWithHeartbeat(upstreamResponse, env, requestId) {
  const upstreamBody = upstreamResponse.body

  // 获取延迟配置
  const minDelay = parseInt(env.SSE_HEARTBEAT_DELAY_MIN) || 2000
  const maxDelay = parseInt(env.SSE_HEARTBEAT_DELAY_MAX) || 4000
  const delay = minDelay + Math.random() * (maxDelay - minDelay)

  console.log(JSON.stringify({
    type: "SSE_HEARTBEAT_INIT",
    requestId,
    timeoutMs: Math.round(delay)
  }))

  let heartbeatSent = false
  let firstDataReceived = false
  let heartbeatTimeout = null

  const wrappedStream = new ReadableStream({
    async start(controller) {
      const reader = upstreamBody.getReader()

      // 设置心跳定时器：如果在 delay 时间内没收到数据，发送心跳
      heartbeatTimeout = setTimeout(() => {
        if (!firstDataReceived) {
          const heartbeat = `: heartbeat\n\n`
          controller.enqueue(new TextEncoder().encode(heartbeat))
          heartbeatSent = true

          console.log(JSON.stringify({
            type: "SSE_HEARTBEAT_SENT",
            requestId,
            reason: "upstream_slow"
          }))
        }
      }, delay)

      try {
        while (true) {
          const { done, value } = await reader.read()

          if (done) {
            // 清除定时器
            if (heartbeatTimeout) {
              clearTimeout(heartbeatTimeout)
            }
            controller.close()
            console.log(JSON.stringify({
              type: "SSE_STREAM_COMPLETE",
              requestId,
              heartbeatSent
            }))
            break
          }

          // 首次收到数据
          if (!firstDataReceived) {
            firstDataReceived = true
            // 清除心跳定时器（上游响应足够快，不需要心跳）
            if (heartbeatTimeout) {
              clearTimeout(heartbeatTimeout)
              heartbeatTimeout = null
            }

            console.log(JSON.stringify({
              type: "SSE_FIRST_DATA_RECEIVED",
              requestId,
              heartbeatSent
            }))
          }

          controller.enqueue(value)
        }
      } catch (error) {
        if (heartbeatTimeout) {
          clearTimeout(heartbeatTimeout)
        }
        console.log(JSON.stringify({
          type: "SSE_STREAM_ERROR",
          requestId,
          error: error.message
        }))
        controller.error(error)
      }
    },

    cancel(reason) {
      if (heartbeatTimeout) {
        clearTimeout(heartbeatTimeout)
      }
      console.log(JSON.stringify({
        type: "SSE_STREAM_CANCELLED",
        requestId,
        reason: reason ? String(reason) : "client disconnected"
      }))
      upstreamBody.cancel(reason)
    }
  })

  return new Response(wrappedStream, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: upstreamResponse.headers
  })
}
