package main

import (
	"fmt"
	"strings"
)

// edgeSpec describes one relationship property to fetch.
//
// Personal specs return rows (?a ?b) meaning "?a wdt:Prop ?b"; the output edge
// is a→b of type typ, or b→a when reverse is set (e.g. "a has father b" means
// b is a parent of a). Hub specs return (?p ?hub ?hubLabel) and the output
// edge is person→hub.
type edgeSpec struct {
	name    string // job name suffix
	prop    string // Wikidata property, e.g. "P26"
	typ     string // graph edge type name
	reverse bool
	hub     bool
	extra   string // extra triple patterns for hub specs
}

var edgeSpecs = []edgeSpec{
	{name: "spouse", prop: "P26", typ: "spouse"},
	{name: "child", prop: "P40", typ: "parent"},
	{name: "father", prop: "P22", typ: "parent", reverse: true},
	{name: "mother", prop: "P25", typ: "parent", reverse: true},
	{name: "sibling", prop: "P3373", typ: "sibling"},
	{name: "partner", prop: "P451", typ: "partner"},
	{name: "advisor", prop: "P184", typ: "advisor", reverse: true},
	{name: "student", prop: "P1066", typ: "student"},
	{name: "cast", prop: "P161", typ: "cast", hub: true},                                         // ?hub wdt:P161 ?p
	{name: "member", prop: "P463", typ: "member", hub: true, extra: "?hub wdt:P31 wd:Q215380 ."}, // ?p wdt:P463 ?hub
	{name: "team", prop: "P54", typ: "team", hub: true},                                          // ?p wdt:P54 ?hub
}

func header(job string, page int) string { return fmt.Sprintf("# job=%s page=%d\n", job, page) }

const labelService = `SERVICE wikibase:label { bd:serviceParam wikibase:language "en" . }`

// peopleQuery is stage 1: humans with at least minSitelinks sitelinks. It
// deliberately avoids the English-Wikipedia join and the label service,
// which time out on WDQS when run over every human.
//
// WDQS cannot sort or deeply page all humans within its 60 s limit (measured:
// ORDER BY and offsets beyond a few thousand time out). In sample mode the
// query therefore has no ORDER BY and relies on shallow OFFSET pages over a
// reasonably dense result set (minSitelinks ~40); the sample is "the first N
// matches", not "the N most famous". Full mode (ORDER BY ?p) is kept for
// completeness but is not expected to work on WDQS; use the dump instead.
func peopleQuery(page, offset, limit, minSitelinks int, sample bool) string {
	var b strings.Builder
	b.WriteString(header("people", page))
	b.WriteString("SELECT ?p ?sl WHERE {\n")
	b.WriteString("  ?p wdt:P31 wd:Q5 .\n")
	b.WriteString("  ?p wikibase:sitelinks ?sl .\n")
	fmt.Fprintf(&b, "  FILTER(?sl >= %d)\n}\n", max(minSitelinks, 1))
	if !sample {
		b.WriteString("ORDER BY ?p\n")
	}
	fmt.Fprintf(&b, "LIMIT %d OFFSET %d\n", limit, offset)
	return b.String()
}

// detailQuery is stage 2: for a small set of QIDs, keep those with an English
// Wikipedia article and return their English label and description.
func detailQuery(page int, qids []string) string {
	var b strings.Builder
	b.WriteString(header("people-detail", page))
	b.WriteString("SELECT ?p ?pLabel ?pDescription WHERE {\n")
	b.WriteString(values("?p", qids))
	b.WriteString("  ?art schema:about ?p ; schema:isPartOf <https://en.wikipedia.org/> .\n")
	b.WriteString("  " + labelService + "\n}\n")
	return b.String()
}

func values(v string, qids []string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "  VALUES %s {", v)
	for _, q := range qids {
		b.WriteString(" wd:" + q)
	}
	b.WriteString(" }\n")
	return b.String()
}

// edgeQuery builds one page of a relationship query. If chunk is non-nil the
// query is restricted to those people (VALUES); otherwise it is an
// OFFSET/LIMIT page over the whole property.
func edgeQuery(s edgeSpec, page int, chunk []string, pageSize int) string {
	var b strings.Builder
	b.WriteString(header("edges:"+s.name, page))
	person := "?a"
	vars := "?a ?b"
	if s.hub {
		person = "?p"
		vars = "?p ?hub ?hubLabel"
	}
	fmt.Fprintf(&b, "SELECT %s WHERE {\n", vars)
	if chunk != nil {
		b.WriteString(values(person, chunk))
	}
	switch {
	case s.hub && s.name == "cast":
		fmt.Fprintf(&b, "  ?hub wdt:%s ?p .\n", s.prop)
	case s.hub:
		fmt.Fprintf(&b, "  ?p wdt:%s ?hub .\n", s.prop)
	default:
		fmt.Fprintf(&b, "  ?a wdt:%s ?b .\n", s.prop)
	}
	if s.extra != "" {
		b.WriteString("  " + s.extra + "\n")
	}
	if s.hub {
		b.WriteString("  " + labelService + "\n")
	}
	b.WriteString("}\n")
	if chunk == nil {
		order := "?a ?b"
		if s.hub {
			order = "?p ?hub"
		}
		fmt.Fprintf(&b, "ORDER BY %s\nLIMIT %d OFFSET %d\n", order, pageSize, page*pageSize)
	}
	return b.String()
}
