// Command build converts fetched JSON-lines data into the graph and index
// files the server loads.
package main

import (
	"flag"
	"log"
	"path/filepath"
)

func main() {
	in := flag.String("in", "data", "directory with entities.jsonl and edges.jsonl")
	out := flag.String("out", "data", "directory for graph.bin, index.bin, meta.json")
	flag.Parse()
	people, hubs, edges, err := Build(filepath.Join(*in, "entities.jsonl"), filepath.Join(*in, "edges.jsonl"), *out)
	if err != nil {
		log.Fatalf("build: %v", err)
	}
	log.Printf("built: %d people, %d hubs, %d edges → %s", people, hubs, edges, *out)
}
