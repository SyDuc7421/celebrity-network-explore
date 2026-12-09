package index

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
)

func names(es []Entity) []string {
	var out []string
	for _, e := range es {
		out = append(out, e.Name)
	}
	return out
}

func TestSearchDiacritics(t *testing.T) {
	ix := New([]Entity{{Name: "Beyoncé"}, {Name: "Đặng Thái Sơn"}, {Name: "Zoë"}})
	for q, want := range map[string]string{"beyonce": "Beyoncé", "BEYONCÉ": "Beyoncé", "dang thai": "Đặng Thái Sơn", "zoe": "Zoë"} {
		got := ix.Search(q, 5)
		if len(got) != 1 || got[0].Name != want {
			t.Fatalf("Search(%q) = %v, want [%s]", q, names(got), want)
		}
	}
}

func TestSearchWordPrefix(t *testing.T) {
	ix := New([]Entity{{Name: "Tom Hanks"}, {Name: "Tim Allen"}})
	for _, q := range []string{"hanks", "tom han", "TOM", "  hanks "} {
		got := ix.Search(q, 5)
		if len(got) != 1 || got[0].Name != "Tom Hanks" {
			t.Fatalf("Search(%q) = %v, want [Tom Hanks]", q, names(got))
		}
	}
}

func TestSearchRanking(t *testing.T) {
	ix := New([]Entity{
		{Name: "John Smith", Desc: "English footballer", Sitelinks: 3},
		{Name: "John Smith", Desc: "explorer, colonist of Virginia", Sitelinks: 90},
		{Name: "John Smithson", Desc: "chemist", Sitelinks: 50},
	})
	got := ix.Search("john smith", 5)
	if len(got) != 3 || got[0].Desc != "explorer, colonist of Virginia" || got[1].Name != "John Smithson" || got[2].Desc != "English footballer" {
		t.Fatalf("ranking wrong: %+v", got)
	}
}

func TestSearchBlankAndLong(t *testing.T) {
	ix := New([]Entity{{Name: "Tom Hanks"}})
	for _, q := range []string{"", "   ", "\t\n", strings.Repeat("a", 10000)} {
		if got := ix.Search(q, 5); len(got) != 0 {
			t.Fatalf("Search(%q...) = %v, want empty", q[:min(len(q), 5)], got)
		}
	}
}

func TestSearchSkipsHubs(t *testing.T) {
	ix := New([]Entity{{Name: "Cast Away", Hub: true}, {Name: "Castor Troy"}})
	got := ix.Search("cast", 5)
	if len(got) != 1 || got[0].Name != "Castor Troy" {
		t.Fatalf("got %v", names(got))
	}
}

func TestSearchLimit(t *testing.T) {
	var ents []Entity
	for i := 0; i < 100; i++ {
		ents = append(ents, Entity{Name: fmt.Sprintf("Person %d", i)})
	}
	ix := New(ents)
	if n := len(ix.Search("person", 0)); n != 10 {
		t.Fatalf("default limit = %d, want 10", n)
	}
	if n := len(ix.Search("person", 1000)); n != 50 {
		t.Fatalf("capped limit = %d, want 50", n)
	}
	if n := len(ix.Search("person", 3)); n != 3 {
		t.Fatalf("limit 3 = %d", n)
	}
}

func TestEntityLookup(t *testing.T) {
	ix := New([]Entity{{Name: "A", QID: "Q1"}, {Name: "B", QID: "Q2"}})
	e, ok := ix.Entity(1)
	if !ok || e.QID != "Q2" || e.ID != graph.NodeID(1) {
		t.Fatalf("Entity(1) = %+v %v", e, ok)
	}
	for _, id := range []graph.NodeID{-1, 2, 1 << 30} {
		if _, ok := ix.Entity(id); ok {
			t.Fatalf("Entity(%d) should not exist", id)
		}
	}
	if ix.Len() != 2 {
		t.Fatalf("Len = %d", ix.Len())
	}
}

func TestRoundTrip(t *testing.T) {
	ix := New([]Entity{{Name: "Tom Hanks", QID: "Q2263", Desc: "actor", Sitelinks: 200}, {Name: "Cast Away", Hub: true}})
	var buf bytes.Buffer
	if err := Write(&buf, ix); err != nil {
		t.Fatal(err)
	}
	ix2, err := Read(&buf)
	if err != nil {
		t.Fatal(err)
	}
	got := ix2.Search("hanks", 5)
	if len(got) != 1 || got[0].QID != "Q2263" || got[0].ID != 0 {
		t.Fatalf("after round trip: %+v", got)
	}
	if h, _ := ix2.Entity(1); !h.Hub {
		t.Fatal("hub flag lost")
	}
	if _, err := Read(bytes.NewReader([]byte("garbage"))); err == nil {
		t.Fatal("want error for garbage")
	}
}
