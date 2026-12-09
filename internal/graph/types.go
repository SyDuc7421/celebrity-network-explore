// Package graph holds the in-memory relationship graph: a CSR adjacency
// structure with typed edges, hub nodes (films, bands, teams), shortest-path
// search and network statistics.
package graph

// NodeID is a dense node index in 0..NumNodes-1.
type NodeID int32

// EdgeType labels a relationship. Zero is invalid.
type EdgeType uint8

const (
	Spouse EdgeType = iota + 1
	Child
	Parent
	Sibling
	Partner
	Advisor
	Student
	Cast
	Member
	Team
	numEdgeTypes
)

var typeNames = [numEdgeTypes]string{
	Spouse: "spouse", Child: "child", Parent: "parent", Sibling: "sibling",
	Partner: "partner", Advisor: "advisor", Student: "student",
	Cast: "cast", Member: "member", Team: "team",
}

var typeLabels = [numEdgeTypes]string{
	Spouse: "spouse of", Child: "child of", Parent: "parent of", Sibling: "sibling of",
	Partner: "partner of", Advisor: "doctoral advisor of", Student: "student of",
	Cast: "cast member in", Member: "member of", Team: "player for",
}

// Name is the short machine name used in data files and JSON ("spouse").
func (t EdgeType) Name() string {
	if t == 0 || t >= numEdgeTypes {
		return ""
	}
	return typeNames[t]
}

// Label is the human phrase read from the edge's source to its target.
func (t EdgeType) Label() string {
	if t == 0 || t >= numEdgeTypes {
		return ""
	}
	return typeLabels[t]
}

// ParseEdgeType maps a machine name back to its type; ok is false if unknown.
func ParseEdgeType(name string) (EdgeType, bool) {
	for t := Spouse; t < numEdgeTypes; t++ {
		if typeNames[t] == name {
			return t, true
		}
	}
	return 0, false
}

// Inverse is the type of the reverse edge.
func (t EdgeType) Inverse() EdgeType {
	switch t {
	case Child:
		return Parent
	case Parent:
		return Child
	case Advisor:
		return Student
	case Student:
		return Advisor
	}
	return t
}

// Personal reports whether t is a person-to-person relationship (as opposed
// to a link to a hub node).
func (t EdgeType) Personal() bool {
	return t != 0 && t < numEdgeTypes && t != Cast && t != Member && t != Team
}

// TypeMask is a set of edge types.
type TypeMask uint16

// MaskOf builds a mask from types.
func MaskOf(ts ...EdgeType) TypeMask {
	var m TypeMask
	for _, t := range ts {
		m |= 1 << t
	}
	return m
}

// Has reports whether t is in the mask.
func (m TypeMask) Has(t EdgeType) bool { return m&(1<<t) != 0 }

var (
	PersonalTypes     = MaskOf(Spouse, Child, Parent, Sibling, Partner, Advisor, Student)
	ProfessionalTypes = MaskOf(Cast, Member, Team)
	AllTypes          = PersonalTypes | ProfessionalTypes
)
