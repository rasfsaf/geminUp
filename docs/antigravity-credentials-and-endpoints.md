# Antigravity Cloud Code Transport & Credential Architecture

This document describes the exact protocol, endpoints, credential storage, token refresh lifecycle, and wire formats utilized by Google Antigravity (IDE & Language Server) when communicating with the upstream Google Cloud Code platform (`daily-cloudcode-pa.googleapis.com`). It serves as the authoritative blueprint for building multi-account pooling, session rotation, and upstream proxy gateways.

---

## 1. Local Credential Storage (Windows Credential Manager)

Antigravity stores its primary authentication credentials inside the native Windows Credential Manager under a generic credential target.

### 1.1 Credential Target Details
- **Target Name:** `gemini:antigravity`
- **Credential Type:** `GENERIC` (Type `1`)
- **Username:** `antigravity`
- **Persistence:** Local Machine (`CRED_PERSIST_LOCAL_MACHINE`)

### 1.2 Credential Blob JSON Schema
Reading the credential blob via Win32 `CredReadW` yields a UTF-8 encoded JSON string with the following structure:

```json
{
  "token": {
    "access_token": "ya29.a0AehfTO...",
    "token_type": "Bearer",
    "refresh_token": "1//03XkB...",
    "expiry": "2026-11-14T17:05:54.2653189+03:00",
    "expires_in": 3599
  },
  "auth_method": "consumer",
  "id_token_email": "user@gmail.com",
  "writer_id": "KDDFgiATT7UKM-AEjTHhp7mtaeFGVR6Wl-8QhhX-5mc"
}
```

### 1.3 Programmatic Access via Win32 API (`advapi32.dll`)
To extract or update the credential without interactive prompts:
```python
import ctypes, json
from ctypes import wintypes

class CREDENTIAL(ctypes.Structure):
    _fields_ = [
        ('Flags', wintypes.DWORD),
        ('Type', wintypes.DWORD),
        ('TargetName', wintypes.LPWSTR),
        ('Comment', wintypes.LPWSTR),
        ('LastWritten', wintypes.FILETIME),
        ('CredentialBlobSize', wintypes.DWORD),
        ('CredentialBlob', ctypes.POINTER(ctypes.c_byte)),
        ('Persist', wintypes.DWORD),
        ('AttributeCount', wintypes.DWORD),
        ('Attributes', ctypes.c_void_p),
        ('TargetAlias', wintypes.LPWSTR),
        ('UserName', wintypes.LPWSTR),
    ]

advapi32 = ctypes.WinDLL('advapi32', use_last_error=True)

# Read
pcred = ctypes.POINTER(CREDENTIAL)()
if advapi32.CredReadW('gemini:antigravity', 1, 0, ctypes.byref(pcred)):
    raw = bytes(pcred.contents.CredentialBlob[:pcred.contents.CredentialBlobSize]).decode('utf-8')
    advapi32.CredFree(pcred)
    creds = json.loads(raw)
```

---

## 2. OAuth 2.0 Token Refresh Lifecycle

When `token.access_token` expires (after 3600 seconds), requests to Google Cloud Code fail with `HTTP 401 UNAUTHENTICATED`. The client refreshes the token against Google's OAuth endpoint.

### 2.1 Token Endpoint
- **URL:** `https://oauth2.googleapis.com/token`
- **Method:** `POST`
- **Content-Type:** `application/x-www-form-urlencoded`

### 2.2 Google Cloud Code OAuth Client Credentials
Extracted at runtime from `language_server.exe`:
- **Client ID:** `<EXTRACTED_CLIENT_ID>`
- **Client Secret:** `<EXTRACTED_CLIENT_SECRET>`

### 2.3 Refresh Request Body
```
client_id=<EXTRACTED_CLIENT_ID>&client_secret=<EXTRACTED_CLIENT_SECRET>&grant_type=refresh_token&refresh_token=<REFRESH_TOKEN>
```

### 2.4 Refresh Response
```json
{
  "access_token": "ya29.a0AehfTOn...",
  "expires_in": 3599,
  "scope": "https://www.googleapis.com/auth/userinfo.email openid",
  "token_type": "Bearer"
}
```

---

## 3. Upstream Endpoints & Service Mesh

Antigravity directs all code intelligence, chat, and agent execution to Google Cloud Code PA (Companion API):

### 3.1 Primary Endpoints
| Endpoint | Method | Path | Purpose |
| :--- | :--- | :--- | :--- |
| **Model Catalog** | `POST` | `https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels` | Discovers active upstream models, limits, and capabilities |
| **Inference (SSE)**| `POST` | `https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse` | Streams completions, agent thoughts, and tool invocations |
| **Code Assist Init**| `POST` | `https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist` | Initializes user tier, project binding, and quota buckets |

---

## 4. HTTP Headers Specification

All outbound requests to `daily-cloudcode-pa.googleapis.com` require the following headers:

```http
POST /v1internal:streamGenerateContent?alt=sse HTTP/1.1
Host: daily-cloudcode-pa.googleapis.com
User-Agent: antigravity/hub/2.32.1 (aidev_client; os_type=windows; arch=amd64; cl=1019359392)
Authorization: Bearer ya29.a0AehfTO...
Content-Type: application/json
Accept-Encoding: gzip
```

---

## 5. Wire Format & JSON Schemas

### 5.1 Inference Request Body (`/v1internal:streamGenerateContent?alt=sse`)
```json
{
  "project": "aicode-consumers",
  "requestId": "agent/<conversation_id>/<timestamp>/<message_id>",
  "request": {
    "contents": [
      {
        "role": "user",
        "parts": [
          { "text": "Your prompt here" }
        ]
      }
    ],
    "generationConfig": {
      "thinkingConfig": {
        "includeThoughts": true,
        "thinkingLevel": "MEDIUM"
      }
    },
    "sessionId": "-3750763034362895579"
  },
  "model": "gemini-3.8-flash-high",
  "userAgent": "antigravity",
  "requestType": "agent"
}
```

### 5.2 Server-Sent Events (SSE) Response Format
Streaming chunks arrive as lines prefixed with `data: `:
```
data: {"response": {"candidates": [{"content": {"role": "model", "parts": [{"text": "Hello! How can I assist you today?"}]}}], "usageMetadata": {"promptTokenCount": 15, "candidatesTokenCount": 9, "totalTokenCount": 24}}}
```

### 5.3 Error Format
When a model is unprovisioned or disabled (e.g. Gemini 4 placeholders), Google Edge Server Frontend (`ESF`) returns HTTP 404:
```json
{
  "error": {
    "code": 404,
    "message": "Requested entity was not found.",
    "status": "NOT_FOUND"
  }
}
```
Response headers include:
- `Server: ESF`
- `x-cloudaicompanion-trace-id: <64-bit-hex>`

---

## 6. Local Daemon Discovery (`hub_<port>.json`)

The running `language_server.exe` instance announces its ports and authentication token via an ephemeral discovery file:
- **Location:** `%USERPROFILE%\.gemini\antigravity\daemon\hub_<HTTP_PORT>.json`
- **Schema:**
```json
{
  "pid": 11072,
  "httpsPort": 51575,
  "httpPort": 51576,
  "lsVersion": "2.32.1",
  "csrfToken": "43e17b3a-2321-4c6b-a196-c02667f95bde"
}
```

The Electron IDE communicates with `https://127.0.0.1:<httpsPort>` presenting `X-Codeium-Csrf-Token` or `X-Csrf-Token`.

---

## 7. Account Pool Proxy Architecture

For building high-throughput, quota-resilient proxy clusters:

```
[ Antigravity IDE / Language Server ]
                 │
                 ▼ (HTTP CONNECT / SOCKS5)
      [ geminUp Router & Gateway ]
                 │
                 ├── Account Pool Registry (`accounts.json`)
                 │   ├── Account A (Bearer ya29... / Refresh Token)
                 │   ├── Account B (Bearer ya29... / Refresh Token)
                 │   └── Account C (Bearer ya29... / Refresh Token)
                 │
                 ▼ (Dynamic Round-Robin / Quota-Aware Failover)
[ https://daily-cloudcode-pa.googleapis.com ]
```

1. **Token Refresh Worker:** Periodically checks expiry of each pooled account and refreshes `access_token` against `oauth2.googleapis.com/token`.
2. **Transparent Header Rewriter:** Replaces `Authorization: Bearer <TOKEN>` with the active account's bearer token.
3. **Failover Handler:** If an account receives `HTTP 429 RESOURCE_EXHAUSTED`, marks the account as throttled and immediately replays the SSE stream on the next available account in the pool.
