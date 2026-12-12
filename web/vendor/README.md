# Vendored browser libraries

Loaded by classic `<script>` tags in `index.html` (graphology, layouts, then sigma). Nothing here is built at
runtime and nothing is fetched from a CDN. All are MIT licensed; see `LICENSES.md`.

| File | Source | Global |
|------|--------|--------|
| `sigma.min.js` | `sigma@4.1.0` `dist/sigma.min.js` | `Sigma` |
| `graphology.umd.min.js` | `graphology@0.26.0` `dist/graphology.umd.min.js` | `graphology` |
| `layouts.min.js` | bundle of `graphology-layout-forceatlas2@0.10.1` and `graphology-layout-noverlap@0.4.2` | `GraphologyLayouts` (`{ forceAtlas2, noverlap }`) |

`layouts.min.js` is the only file we build. Those two packages are CommonJS only, so they were bundled once
from `layouts.entry.js` (about 14.5 KB):

```sh
mkdir scratch && cd scratch && npm init -y
npm i graphology graphology-layout-forceatlas2@0.10.1 graphology-layout-noverlap@0.4.2 esbuild
cp ../web/vendor/layouts.entry.js entry.js
npx esbuild entry.js --bundle --minify --format=iife --outfile=layouts.min.js
```

To upgrade sigma or graphology, `npm pack` the new version and copy the same `dist/` file over.
