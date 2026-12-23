# Move-out Witness

Photo evidence for your rental deposit. Take the same photo at move-in and at move-out. **NVIDIA Nemotron 3.5 Super VL**, served by **Nebius Token Factory**, compares each pair, separates *new changes* from *marks that were already there*, and draws a box around each one. **Qwen3 30B A3B Instruct** (also on Token Factory) then drafts a calm, factual message to the landlord. Every photo gets a SHA-256 fingerprint so the report can be checked later.

- Live demo: https://didrod205.github.io/move-out-witness/ (press "Use sample pair", then "Compare photos")
- API proxy: https://move-out-witness.gdode2080.workers.dev/health

## One-minute version
1. Who: renters at the end of a lease.
2. Input: a move-in photo and a move-out photo of the same spot.
3. Output: a numbered list of new changes and pre-existing marks with boxes on the photo, a drafted message, and a printable report with photo fingerprints.
4. What is different: the model compares two images side by side instead of describing one, and it is told to protect the tenant from being blamed for marks that were visible at move-in. It only describes what it sees; it never decides who pays.

## How it uses Nebius Token Factory
| Step | Model on Token Factory | Call |
|---|---|---|
| Compare photo pair | `nvidia/Nemotron-3.5-Super-VL` | `POST https://api.tokenfactory.nebius.com/v1/chat/completions` with two `image_url` parts, JSON output with boxes (0 to 1000 grid) |
| Draft message | `Qwen/Qwen3-30B-A3B-Instruct-2507` | same endpoint, text only, facts passed as JSON, "never invent damage, costs, laws or dates" |

The page shows a live trace for every call: model, latency, prompt and image tokens, reasoning tokens and an estimated cost from the Token Factory catalog prices. Calls go straight to the Token Factory API; no third-party router.

## Architecture
```
Browser (GitHub Pages, static index.html)
  resize to 1024 px JPEG, SHA-256 in the browser
        |
        v  POST /compare, /letter
Cloudflare Worker (worker/worker.js)
  API key as a Worker secret, rate limits in KV (4 per minute and 30 per day per IP, 400 per day overall)
        |
        v
Nebius Token Factory  ->  Nemotron 3.5 Super VL  |  Qwen3 30B A3B Instruct
```

## Run it yourself
1. Create a Nebius Token Factory API key.
2. Deploy `worker/worker.js` as a Cloudflare Worker (module syntax) with a secret `NEBIUS_API_KEY` and a KV binding named `RL`.
3. Set `API` at the top of the script in `index.html` to your Worker URL and serve the folder with any static server, for example `python3 -m http.server 8080`.

## Limits and honesty
- The model can miss small marks or mark a lighting change as a stain. Each finding shows a confidence level, and the tenant edits the message before sending.
- Not legal advice. The app does not judge normal wear or deposit law.
- The sample photos in `samples/` were generated with ChatGPT for the demo; they are not a real apartment.
- Idea, code, copy and video were made by Claude (AI agent); the entrant Kyoungchan Yang reviewed and approved.

## License
MIT, see `LICENSE`.
