// Package index is the searchable name index: entity metadata for every graph
// node plus case- and diacritic-insensitive prefix search over people.
package index

import (
	"encoding/gob"
	"errors"
	"io"
	"sort"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
)

// Entity describes one graph node. ID equals its position in the index.
type Entity struct {
	ID        graph.NodeID
	QID       string
	Name      string
	Desc      string
	Sitelinks int
	Hub       bool
}

const (
	defaultLimit = 10
	maxLimit     = 50
	maxQueryLen  = 100
	fileMagic    = "CNI1"
)

var specialFold = strings.NewReplacer("đ", "d", "ø", "o", "ł", "l", "æ", "ae", "œ", "oe", "ß", "ss")

// fold lowercases, strips diacritics and collapses whitespace.
func fold(s string) string {
	s = specialFold.Replace(strings.ToLower(s))
	var b strings.Builder
	for _, r := range norm.NFD.String(s) {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(r)
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

type key struct {
	ent int32
	off uint16
}

// Index holds entities and a sorted list of name-suffix keys (one per word
// start of each person's folded name).
type Index struct {
	ents   []Entity
	folded []string
	keys   []key
}

// New builds an index; entity i gets ID i.
func New(ents []Entity) *Index {
	ix := &Index{ents: make([]Entity, len(ents)), folded: make([]string, len(ents))}
	copy(ix.ents, ents)
	for i := range ix.ents {
		ix.ents[i].ID = graph.NodeID(i)
		if ix.ents[i].Hub {
			continue
		}
		f := fold(ix.ents[i].Name)
		if len(f) > 1000 {
			f = f[:1000]
		}
		ix.folded[i] = f
		ix.keys = append(ix.keys, key{int32(i), 0})
		for j := 0; j < len(f); j++ {
			if f[j] == ' ' && j+1 < len(f) {
				ix.keys = append(ix.keys, key{int32(i), uint16(j + 1)})
			}
		}
	}
	sort.Slice(ix.keys, func(a, b int) bool { return ix.suffix(ix.keys[a]) < ix.suffix(ix.keys[b]) })
	return ix
}

func (ix *Index) suffix(k key) string { return ix.folded[k.ent][k.off:] }

func (ix *Index) Len() int { return len(ix.ents) }

// Entity returns the entity with the given ID.
func (ix *Index) Entity(id graph.NodeID) (Entity, bool) {
	if id < 0 || int(id) >= len(ix.ents) {
		return Entity{}, false
	}
	return ix.ents[id], true
}

func better(a, b Entity) bool {
	if a.Sitelinks != b.Sitelinks {
		return a.Sitelinks > b.Sitelinks
	}
	if a.Name != b.Name {
		return a.Name < b.Name
	}
	return a.ID < b.ID
}

// Search returns up to limit people whose name, or any word-start of it,
// begins with q. Ranked by Sitelinks desc, then name. limit<=0 → 10, max 50.
func (ix *Index) Search(q string, limit int) []Entity {
	q = fold(q)
	if q == "" || len(q) > maxQueryLen {
		return nil
	}
	if limit <= 0 {
		limit = defaultLimit
	}
	if limit > maxLimit {
		limit = maxLimit
	}
	start := sort.Search(len(ix.keys), func(i int) bool { return ix.suffix(ix.keys[i]) >= q })
	var top []Entity
	for i := start; i < len(ix.keys) && strings.HasPrefix(ix.suffix(ix.keys[i]), q); i++ {
		e := ix.ents[ix.keys[i].ent]
		if len(top) == limit && !better(e, top[len(top)-1]) {
			continue
		}
		dup := false
		for _, t := range top {
			if t.ID == e.ID {
				dup = true
				break
			}
		}
		if dup {
			continue
		}
		pos := sort.Search(len(top), func(j int) bool { return better(e, top[j]) })
		top = append(top, Entity{})
		copy(top[pos+1:], top[pos:])
		top[pos] = e
		if len(top) > limit {
			top = top[:limit]
		}
	}
	return top
}

type fileFormat struct {
	Magic string
	Ents  []Entity
}

// Write serialises the entities (the search keys are rebuilt on Read).
func Write(w io.Writer, ix *Index) error {
	return gob.NewEncoder(w).Encode(fileFormat{Magic: fileMagic, Ents: ix.ents})
}

// Read loads an index written by Write.
func Read(r io.Reader) (*Index, error) {
	var f fileFormat
	if err := gob.NewDecoder(r).Decode(&f); err != nil {
		return nil, err
	}
	if f.Magic != fileMagic {
		return nil, errors.New("index: bad magic header")
	}
	return New(f.Ents), nil
}
