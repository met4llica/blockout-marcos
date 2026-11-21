# Modifications

This distribution is derived from Blockout by Sam Wasserman and retains the
original `LICENSE`, `NOTICE`, credits, and citation metadata.

Frozen upstream base: `6a85105101a0504e38c330b0caae010c957b2321`.

Portable desktop work added in 2026, contributed by
**Gumbii Digital** ([github.com/GumbiiDigital](https://github.com/GumbiiDigital)):

- Windows 11 x64 packaging with a per-user NSIS installer and native window chrome.
- Portable project-relative paths, Windows-safe filenames, and cross-platform UI labels.
- Shared platform configuration and FFmpeg discovery with deterministic asset checks.
- Versioned local-control discovery compatible with existing unversioned descriptors.
- Process-tree-aware export cancellation and cross-platform FFmpeg concat files.
- Windows/macOS/Linux CI, packaging provenance, third-party notices, and SBOM generation.

Downstream distributors should append their own branding and behavioral changes
to this file rather than replacing the original attribution.

Every upstream file changed by this port and capable of carrying comments has
a prominent first-lines notice pointing back to this manifest. The following
changed structured/generated files cannot accept comments without invalidating
their format, so this manifest is their file-level change notice:

- `package.json`
- `package-lock.json`
- `tsconfig.json`
- `tsconfig.node.json`

New binary and structured release artifacts are likewise identified here:
`build/icon.ico` and `ASSET_MANIFEST.json`. Patch inputs retain their exact
patch syntax and are documented by path under `third_party/ffmpeg/`.

A stable or commercial distribution remains gated on upstream/trademark
permission, platform code signing/notarization, a final FFmpeg/H.264
distribution review, and the ordinary complete third-party compliance review.

## Marcos adaptation, Tanda A

- Video and still prompts share scene and lighting. Timing beats preserve changes in travel, pauses, turns, named motion presets, and the camera position relative to the direction of travel.
- Continuity cards support text-only instructions and optional subject assignments through the Continuity inspector. Older cards remain readable and can be assigned in the inspector.
- Export timing follows encoded frame count across prompts, guides, montage cuts, metadata, and subtitles. Package READMEs list the exported files and their attachment roles.

## Marcos adaptation, Tanda B

- MCP clients can create, reopen and save projects by path and navigate or reorder shots by stable ID. Reordering preserves the active selection. Opening or creating over unsaved edits requires explicit consent.
- `new_shot` supports independent continuation from the active shot’s last exported frame. It captures world positions, headings, procedural and keyframed poses, the camera pose and lens, and shot-local lighting. Shared coverage remains available. Projects without continuation fields retain their existing behavior.
- Shot and scene exports have session-scoped job IDs, status, cancellation, and recoverable results. An optional client-supplied job ID makes retries idempotent. Scene exports lock edits through the montage and restore the original selection and playhead.
- The MCP regression exercises the stdio bridge from project creation through three vertical shots and a frame-counted montage. It checks both cuts, export references, invalid input, cancellation, and reconnecting after a client timeout.

## Marcos adaptation, framing and export review

- Prompt framing uses camera position relative to the subject’s eyeline and lens tilt together. Vertical placement uses the center of the visible body extent.
- The MCP can edit and remove marks by ID, import and assign continuity references, edit scene and shot reel layers, select clip variants, and set splice notes. The app’s undo and project save mechanisms apply to these edits.
- Reel briefs include the hook, timed text, voiceover, music, and ambience. Prompts clip voiceover to shot-relative frame timing, including cues that span a cut.
- Scene packages include a variant review sheet with decoded first and last clip frames beside the sketch, plus variant IDs, missing-edge statuses, and notes.
- Package preflight validates the installed profile’s aspect and duration limits and project reference access before rendering. It reports editable prompt placeholders as warnings.
