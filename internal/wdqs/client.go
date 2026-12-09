// Package wdqs is a small, polite client for the Wikidata Query Service.
package wdqs

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const DefaultEndpoint = "https://query.wikidata.org/sparql"

// Client sends SPARQL queries, never faster than MinInterval, retrying
// transient failures (429, 5xx, network errors) with exponential backoff.
type Client struct {
	Endpoint    string
	UserAgent   string
	HTTP        *http.Client
	MinInterval time.Duration
	MaxRetries  int                              // retries after the first attempt
	BaseBackoff time.Duration                    // default 2s, doubled per retry
	Logf        func(format string, args ...any) // optional: logs each retry and its cause

	mu   sync.Mutex
	last time.Time
}

type response struct {
	Results struct {
		Bindings []map[string]struct {
			Value string `json:"value"`
		} `json:"bindings"`
	} `json:"results"`
}

type retryable struct{ error }

func (c *Client) wait(ctx context.Context) error {
	c.mu.Lock()
	next := c.last.Add(c.MinInterval)
	now := time.Now()
	if next.Before(now) {
		next = now
	}
	c.last = next
	c.mu.Unlock()
	return sleep(ctx, time.Until(next))
}

func sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// Query runs sparql and returns each result row as variable → value.
// Unbound variables are absent from a row.
func (c *Client) Query(ctx context.Context, sparql string) ([]map[string]string, error) {
	backoff := c.BaseBackoff
	if backoff == 0 {
		backoff = 2 * time.Second
	}
	var lastErr error
	for attempt := 0; attempt <= c.MaxRetries; attempt++ {
		if err := c.wait(ctx); err != nil {
			return nil, err
		}
		rows, retryAfter, err := c.once(ctx, sparql)
		if err == nil {
			return rows, nil
		}
		lastErr = err
		if _, ok := err.(retryable); !ok || ctx.Err() != nil {
			return nil, err
		}
		delay := backoff << attempt
		if retryAfter >= 0 {
			delay = retryAfter
		}
		if c.Logf != nil {
			c.Logf("wdqs: attempt %d failed (%v); retrying in %v", attempt+1, err, delay)
		}
		if err := sleep(ctx, delay); err != nil {
			return nil, err
		}
	}
	return nil, fmt.Errorf("wdqs: giving up after %d retries: %w", c.MaxRetries, lastErr)
}

func (c *Client) once(ctx context.Context, sparql string) ([]map[string]string, time.Duration, error) {
	form := url.Values{"query": {sparql}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, -1, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/sparql-results+json")
	req.Header.Set("User-Agent", c.UserAgent)
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 90 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return nil, -1, retryable{err}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, -1, retryable{err}
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		ra := time.Duration(-1)
		if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s >= 0 {
			ra = time.Duration(s) * time.Second
		}
		return nil, ra, retryable{fmt.Errorf("wdqs: HTTP %d", resp.StatusCode)}
	}
	if resp.StatusCode != http.StatusOK {
		return nil, -1, fmt.Errorf("wdqs: HTTP %d: %.200s", resp.StatusCode, body)
	}
	var r response
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, -1, retryable{fmt.Errorf("wdqs: bad JSON: %w", err)} // truncated responses happen on timeouts
	}
	rows := make([]map[string]string, 0, len(r.Results.Bindings))
	for _, b := range r.Results.Bindings {
		row := make(map[string]string, len(b))
		for k, v := range b {
			row[k] = v.Value
		}
		rows = append(rows, row)
	}
	return rows, -1, nil
}
