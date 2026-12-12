// Package web embeds the static frontend so the server ships as one binary.
package web

import "embed"

//go:embed index.html app.js sky.js sky-view.js strings.js style.css vendor
var FS embed.FS
