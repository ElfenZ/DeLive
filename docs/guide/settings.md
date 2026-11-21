# Settings

DeLive settings are organized into two tabs: **Service** (provider configuration) and **General** (app-wide preferences).

## Service Tab

### Provider Selection

Choose from twelve ASR providers. Each provider has its own set of configuration fields (API keys, endpoints, models, language hints).

### Config Test

All providers support **Test Config**, a button that verifies credentials and connectivity before recording.

![Settings — Service Tab](/images/screenshot-settings-api.png)

### Local Service Discovery

For **Local OpenAI-compatible**, DeLive can:
- Probe the service at the configured base URL
- List installed models via `/v1/models`
- Pull models from Ollama if detected

### Runtime Setup

For **Local whisper.cpp**, the bundled runtime guide helps you:
- Import or download the `whisper-server` binary
- Import or download a `.bin` / `.gguf` model
- Test the runtime configuration

## General Tab

### Interface Language

Switch between **Chinese** (default) and **English**.

### Color Theme

Five accent palettes: **Cyan**, **Violet**, **Rose**, **Green**, **Amber**. Each supports full light and dark mode. The light/dark toggle is in the top navigation bar.

### AI Post-Process

Configure the OpenAI-compatible endpoint for AI features:

| Field | Description | Default |
|-------|-------------|---------|
| Base URL | Chat completions endpoint | `http://127.0.0.1:11434/v1` |
| Model | Model identifier | — |
| API Key | Optional authentication | — |
| Prompt Language | `zh` or `en` | `zh` |

### Meeting Context

Edit meeting backgrounds and topic-specific terms in the topic dialog, under **Recognition and correction context**. The short topic description remains separate.

| Field | Behavior |
|-------|----------|
| **Topic background** | Domain, product, and technical facts; limited to 4,000 Unicode code points per topic |
| **Correction preferences** | Global, AI-only word-level preferences; limited to 2,000 Unicode code points. The fixed ASR-error policy takes priority; this is not paragraph formatting |
| **Use for AI correction** | Enabled by default; adds bounded JSON reference data without changing the fixed Patch protocol |
| **Send to Soniox** | Disabled by default; sends background and enabled glossary targets as Soniox context |
| **Glossary** | Global terms apply across topics; topic terms cover specialized vocabulary. Both support `source -> target` mappings and target-only candidates |

For each selected topic, background and enabled terms independently inherit from the nearest ancestor with a nonempty value. Multiple topics combine after inheritance; shared ancestor data is included once. The default-save topic has priority, then selection order. Topic mappings override conflicting global mappings. Conflicts and budget omissions appear in the read-only context preview rather than blocking recording.

Recording and file-transcription screens show a read-only preview instead of a one-shot editor. With no topic selected, only global terms and AI preferences apply. Soniox prioritizes terms and omits whole background blocks when its context budget is reached; other ASR providers do not receive this context. Both destination switches remain independent.

ASR context freezes when a task starts, including reconnects and file-task recovery. Every new AI correction run resolves the session's current topic links and current topic settings; an already-started correction retains its own snapshot. Updating a topic or linking it after the meeting therefore affects **Redetect**, not previous results. Topic backgrounds are excluded from REST/MCP topic listings. Legacy global backgrounds remain stored with a copy-to-topic migration hint; they are not automatically assigned to any topic.

### Open API

Control external access to DeLive data (Electron only):

| Setting | Description |
|---------|-------------|
| **Enable Open API** | Toggle the local REST API and WebSocket on/off |
| **Access Token** | Optional Bearer token for authentication |
| **Generate Random Token** | Creates a cryptographically random token |
| **Endpoint URLs** | Shows REST and WebSocket URLs with copy buttons |

Electron prefers port `23456` and automatically tries `23457–23460` when the port is occupied. The URLs displayed here are the runtime source of truth. A fallback warning identifies when external MCP servers or scripts must update `DELIVE_API_URL` manually.

::: warning
When Open API is enabled with an empty token, any local process can access your transcription data. Set a token for production use.
:::

### Data Management

- **Export** — download all sessions, tags, and settings as JSON
- **Import** — restore from a backup file (overwrite or merge)

### Desktop Integration

- **Auto-launch** — start DeLive on system login (Windows and macOS)
- **Auto-update** — check for updates automatically
- **Diagnostics export** — generate a redacted JSON bundle for troubleshooting
