package wdqs

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

const okBody = `{"head":{"vars":["p","n"]},"results":{"bindings":[
 {"p":{"type":"uri","value":"http://www.wikidata.org/entity/Q1"},"n":{"type":"literal","value":"Ada"}},
 {"p":{"type":"uri","value":"http://www.wikidata.org/entity/Q2"}}]}}`

func newClient(url string) *Client {
	return &Client{Endpoint: url, UserAgent: "test-agent/1.0", MaxRetries: 3, BaseBackoff: time.Millisecond}
}

func TestQueryParsesBindings(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("query") != "SELECT 1" {
			t.Errorf("query param = %q", r.FormValue("query"))
		}
		w.Write([]byte(okBody))
	}))
	defer srv.Close()
	rows, err := newClient(srv.URL).Query(context.Background(), "SELECT 1")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0]["p"] != "http://www.wikidata.org/entity/Q1" || rows[0]["n"] != "Ada" {
		t.Fatalf("rows = %v", rows)
	}
	if _, ok := rows[1]["n"]; ok {
		t.Fatal("unbound variable must be absent")
	}
}

func TestQueryRetriesOn429ThenSucceeds(t *testing.T) {
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) <= 2 {
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.Write([]byte(okBody))
	}))
	defer srv.Close()
	rows, err := newClient(srv.URL).Query(context.Background(), "q")
	if err != nil || len(rows) != 2 {
		t.Fatalf("rows=%v err=%v", rows, err)
	}
	if calls != 3 {
		t.Fatalf("calls = %d, want 3", calls)
	}
}

func TestQueryGivesUpAfterMaxRetries(t *testing.T) {
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	c := newClient(srv.URL)
	c.MaxRetries = 2
	if _, err := c.Query(context.Background(), "q"); err == nil {
		t.Fatal("want error")
	}
	if calls != 3 { // first try + 2 retries
		t.Fatalf("calls = %d, want 3", calls)
	}
}

func TestQueryDoesNotRetryClientErrors(t *testing.T) {
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		http.Error(w, "bad query", http.StatusBadRequest)
	}))
	defer srv.Close()
	if _, err := newClient(srv.URL).Query(context.Background(), "q"); err == nil || calls != 1 {
		t.Fatalf("err=%v calls=%d, want error after exactly 1 call", err, calls)
	}
}

func TestQuerySetsUserAgentAndAccept(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.UserAgent() != "test-agent/1.0" {
			t.Errorf("User-Agent = %q", r.UserAgent())
		}
		if r.Header.Get("Accept") != "application/sparql-results+json" {
			t.Errorf("Accept = %q", r.Header.Get("Accept"))
		}
		w.Write([]byte(okBody))
	}))
	defer srv.Close()
	if _, err := newClient(srv.URL).Query(context.Background(), "q"); err != nil {
		t.Fatal(err)
	}
}

func TestQueryRespectsMinInterval(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(okBody)) }))
	defer srv.Close()
	c := newClient(srv.URL)
	c.MinInterval = 60 * time.Millisecond
	start := time.Now()
	for i := 0; i < 3; i++ {
		if _, err := c.Query(context.Background(), "q"); err != nil {
			t.Fatal(err)
		}
	}
	if d := time.Since(start); d < 110*time.Millisecond {
		t.Fatalf("3 queries took %v, want >= 120ms of spacing", d)
	}
}

func TestQueryStopsOnCancelledContext(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := newClient(srv.URL).Query(ctx, "q"); err == nil {
		t.Fatal("want error on cancelled context")
	}
}
