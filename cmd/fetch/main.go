// Command fetch downloads people and relationship edges from the Wikidata
// Query Service into JSON-lines files, resumably.
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"time"

	"github.com/syduc7421/celebrity-network-explore/internal/wdqs"
)

func main() {
	out := flag.String("out", "data", "output directory")
	limit := flag.Int("limit-people", 0, "N>0: only the N people with most sitelinks (sample); 0: everyone")
	pageSize := flag.Int("page-size", 1000, "rows per query page")
	chunk := flag.Int("chunk-size", 300, "people per VALUES chunk (sample mode)")
	minSL := flag.Int("min-sitelinks", 0, "only people with at least this many sitelinks")
	interval := flag.Duration("interval", 2*time.Second, "minimum time between queries")
	ua := flag.String("user-agent", "celebrity-network-explore/0.1 (https://github.com/SyDuc7421/celebrity-network-explore)", "User-Agent header")
	flag.Parse()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	client := &wdqs.Client{Endpoint: wdqs.DefaultEndpoint, UserAgent: *ua, MinInterval: *interval, MaxRetries: 5, Logf: log.Printf}
	f := &Fetcher{Q: client, OutDir: *out, PageSize: *pageSize, ChunkSize: *chunk, LimitPeople: *limit, MinSitelinks: *minSL, Logf: log.Printf}
	if err := f.Run(ctx); err != nil {
		log.Fatalf("fetch: %v", err)
	}
	log.Printf("done: %s", *out)
}
