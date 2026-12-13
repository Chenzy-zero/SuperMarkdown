# Markdown rendering compatibility

- Existing relative images are read through the authorized document/workspace image reader. PNG, JPEG, GIF and WebP only, 8 MiB per image. Absolute paths, remote URLs, redirections and paths outside the authorized workspace are rejected.
- The original Markdown image URL remains in the DOM. Rendering uses CSS image replacement.
- Mermaid uses bundled resources, strict mode, no configuration overrides or click handlers, and a generated SVG image in the editor and HTML/PDF export. Invalid or unsupported diagrams remain readable source. Top-level protected source blocks retain the existing editing protection.
- Enable local Vditor math previews. HTML/PDF formulas continue to fall back to source until offline font embedding and export are verified.

## Windows acceptance

Open the S-Harness-slim wiki folder, then Home.md, Workflow.md and Methodology.md. Check the three relative images, both flowcharts, switching tabs and panes, editing ordinary text then saving, source changes, invalid Mermaid, offline HTML/PDF export, and reopening the exact original path references. Check parent-directory images inside a selected workspace and rejection outside it. Verify math blocks and inline math, including source round-trip. No release until actual WebView2 rendering and source integrity checks pass.
