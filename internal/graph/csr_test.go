package graph

import (
	"bytes"
	"reflect"
	"testing"
)

func edgesOf(g *Graph, n NodeID) map[NodeID]EdgeType {
	ids, ts := g.Edges(n)
	m := map[NodeID]EdgeType{}
	for i := range ids {
		m[ids[i]] = ts[i]
	}
	return m
}

func TestBuildStoresBothDirections(t *testing.T) {
	b := NewBuilder(2)
	b.AddEdge(0, 1, Parent)
	g := b.Build()
	if got := edgesOf(g, 0)[1]; got != Parent {
		t.Fatalf("0->1 type = %v, want Parent", got)
	}
	if got := edgesOf(g, 1)[0]; got != Child {
		t.Fatalf("1->0 type = %v, want Child", got)
	}
}

func TestBuildDedupes(t *testing.T) {
	b := NewBuilder(2)
	b.AddEdge(0, 1, Spouse)
	b.AddEdge(0, 1, Spouse)
	b.AddEdge(1, 0, Spouse)
	g := b.Build()
	if g.Degree(0) != 1 || g.Degree(1) != 1 {
		t.Fatalf("degrees = %d,%d want 1,1", g.Degree(0), g.Degree(1))
	}
}

func TestWriteReadRoundTrip(t *testing.T) {
	b := NewBuilder(3)
	b.MarkHub(2)
	b.AddEdge(0, 2, Cast)
	b.AddEdge(1, 2, Cast)
	b.AddEdge(0, 1, Sibling)
	g := b.Build()
	var buf bytes.Buffer
	if err := Write(&buf, g); err != nil {
		t.Fatal(err)
	}
	g2, err := Read(&buf)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(g, g2) {
		t.Fatalf("round trip mismatch:\n%#v\n%#v", g, g2)
	}
	if !g2.IsHub(2) || g2.IsHub(0) {
		t.Fatal("hub flags lost")
	}
}

func TestReadRejectsGarbage(t *testing.T) {
	if _, err := Read(bytes.NewReader([]byte("nope"))); err == nil {
		t.Fatal("want error for garbage")
	}
	var buf bytes.Buffer
	b := NewBuilder(2)
	b.AddEdge(0, 1, Spouse)
	if err := Write(&buf, b.Build()); err != nil {
		t.Fatal(err)
	}
	trunc := buf.Bytes()[:buf.Len()-3]
	if _, err := Read(bytes.NewReader(trunc)); err == nil {
		t.Fatal("want error for truncated data")
	}
}

func TestLabelAndInverse(t *testing.T) {
	if Parent.Inverse() != Child || Child.Inverse() != Parent {
		t.Fatal("parent/child inverse wrong")
	}
	if Spouse.Inverse() != Spouse || Cast.Inverse() != Cast {
		t.Fatal("symmetric inverse wrong")
	}
	if Spouse.Label() != "spouse of" || Parent.Label() != "parent of" || Cast.Label() != "cast member in" {
		t.Fatalf("labels: %q %q %q", Spouse.Label(), Parent.Label(), Cast.Label())
	}
	if !Spouse.Personal() || Cast.Personal() {
		t.Fatal("Personal() wrong")
	}
	if !PersonalTypes.Has(Advisor) || PersonalTypes.Has(Team) || !ProfessionalTypes.Has(Team) {
		t.Fatal("masks wrong")
	}
}
