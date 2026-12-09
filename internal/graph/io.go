package graph

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

var magic = [4]byte{'C', 'N', 'G', '1'}

// Write serialises g: magic, numNodes, numEdges, offsets, neighbours, types, hub flags.
func Write(w io.Writer, g *Graph) error {
	bw := bufio.NewWriter(w)
	if _, err := bw.Write(magic[:]); err != nil {
		return err
	}
	hdr := []int32{int32(g.NumNodes()), int32(len(g.Nbrs))}
	hubBytes := make([]byte, len(g.Hub))
	for i, h := range g.Hub {
		if h {
			hubBytes[i] = 1
		}
	}
	for _, v := range []any{hdr, g.Offsets, g.Nbrs, g.Types, hubBytes} {
		if err := binary.Write(bw, binary.LittleEndian, v); err != nil {
			return err
		}
	}
	return bw.Flush()
}

// Read parses a graph written by Write and validates its structure.
func Read(r io.Reader) (*Graph, error) {
	br := bufio.NewReader(r)
	var m [4]byte
	if _, err := io.ReadFull(br, m[:]); err != nil || m != magic {
		return nil, errors.New("graph: bad magic header")
	}
	var hdr [2]int32
	if err := binary.Read(br, binary.LittleEndian, &hdr); err != nil {
		return nil, fmt.Errorf("graph: header: %w", err)
	}
	n, e := int(hdr[0]), int(hdr[1])
	if n < 0 || e < 0 {
		return nil, errors.New("graph: negative sizes")
	}
	g := &Graph{
		Offsets: make([]int32, n+1),
		Nbrs:    make([]NodeID, e),
		Types:   make([]EdgeType, e),
		Hub:     make([]bool, n),
	}
	hubBytes := make([]byte, n)
	for _, v := range []any{g.Offsets, g.Nbrs, g.Types, hubBytes} {
		if err := binary.Read(br, binary.LittleEndian, v); err != nil {
			return nil, fmt.Errorf("graph: truncated or corrupt: %w", err)
		}
	}
	for i, b := range hubBytes {
		g.Hub[i] = b != 0
	}
	if g.Offsets[0] != 0 || int(g.Offsets[n]) != e {
		return nil, errors.New("graph: inconsistent offsets")
	}
	for i := 0; i < n; i++ {
		if g.Offsets[i] > g.Offsets[i+1] {
			return nil, errors.New("graph: offsets not monotonic")
		}
	}
	for _, nb := range g.Nbrs {
		if nb < 0 || int(nb) >= n {
			return nil, errors.New("graph: neighbour out of range")
		}
	}
	return g, nil
}
