# Formroom Studio

Formroom is a browser-based editor for photos and video. The starter project opens with an editorial portrait so you can try the tools before importing media.

## Run

Requires Node.js 22 or later. There are no package dependencies.

```sh
npm start
```

Open `http://localhost:3000`. Set `PORT` to use a different port. Run `npm run check` to check JavaScript syntax.

## Editing

- **Scan** reads the current photo or video frame for dimensions, brightness, clipping, edge detail, and dominant colors.
- **Adjust** controls exposure, contrast, saturation, warmth, and texture. The local prompt editor recognizes edits such as “warm the tones and bring out the fabric texture,” “make it black and white,” and “expand 20% horizontally.”
- **Reshape** moves pixels under the brush. **Fill** clones a nearby area. **Outfit** recolors fabric under the brush. **Expand** adds mirrored, softened, or solid edges. **Pose** also provides local rotation and horizontal flip.
- **Video** supports playback, trim ranges, grading, and frame capture. Chromium can render edited clips to WebM in real time, up to 1920 pixels on the longest edge. Original files and full-resolution PNG frames are also available for download.
- **Compare** switches to the source. **History** and undo/redo are available during editing. The browser stores imported media, the active edit for each asset, and the project name in IndexedDB. Intermediate undo steps are session-only.

Use photos or videos you have permission to edit. The studio asks users to confirm that they are at least 16 when importing.

## Generative photo edits

For fill and expansion without an API key, install the local LaMa model and restart the studio. Setup requires Python 3 with `venv`, `curl`, and `sha256sum`. It downloads about 208 MB of model data plus the Python dependencies into the ignored `.formroom-ai` directory.

```sh
npm run setup:local-ai
npm start
```

With local AI enabled, **Generative fill** reconstructs the selected region from its surroundings and **Generative expansion** extends the scene into the selected margins. The model runs on the server hosting the studio. The surrounding photo guides both operations. The local model handles image context only and has no prompt input. [Model source and license](https://huggingface.co/Carve/LaMa-ONNX)

### OpenAI prompt editing

Supply `OPENAI_API_KEY` to the server and run `npm start`. The app reads server environment variables or an ignored `.env.local` file. When configured, OpenAI powers prompt-driven fill and expansion, outfit and pose edits, and the general prompt editor. The default model is `gpt-image-1.5`. To use another compatible image-editing model, set `OPENAI_IMAGE_MODEL`.

- In **Fill**, select **Generative fill**, drag a rectangle over the target area, and describe the replacement. The studio blends the result inside the selection and keeps the rest of the photo.
- In **Expand**, select the edges and margin, then choose **Generative expansion**. Describe the surroundings to add. The studio keeps the source photo in place and adds the generated margins.
- **Pose**, **Outfit**, and the **Prompt editor** also accept freeform photo instructions. An optional reference photo gives the model additional visual context.

The server holds the key. Photos and optional references are sent to the configured provider only when a user confirms a generative edit. Local tools run in the browser. Keep a server with a configured key behind access control before making it available to other users.


## GitHub workflow

The check runs on pushes, pull requests, and manual dispatch. Start the server separately from GitHub Actions. The workflow needs no API key. Set the key in the environment of the server that runs Formroom.
