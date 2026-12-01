package canvasdoc_test

import (
	"encoding/json"
	"strings"
	"testing"

	"video-canvas/internal/canvasdoc"
)

func TestCutMediaRoundTrip(t *testing.T) {
	in := exportInput()
	in.Payload = []byte(`{"nodes":[{"id":"n2","type":"canvas","data":{"kind":"cut","timeline":{"tracks":[{"clips":[{"inMs":1200,"host":{"assetId":"90451","src":"/files/a","durationMs":6000}}]}]}}}],"edges":[]}`)
	refs, err := canvasdoc.CollectRefs(in.Payload)
	if err != nil || len(refs.AssetIDs) != 1 {
		t.Fatalf("refs %v: %v", refs, err)
	}
	shared, err := canvasdoc.ProjectShared(in.Payload, func(id string) string { return "/shared/" + id })
	if err != nil || !strings.Contains(string(shared), "/shared/90451") {
		t.Fatalf("shared %s: %v", shared, err)
	}
	doc, _ := mustBuild(t, in)
	encoded, err := json.Marshal(doc)
	if err != nil || strings.Contains(string(encoded), `"assetId"`) {
		t.Fatalf("export: %s", encoded)
	}
	p, _, _ := mustRestore(t, canvasdoc.RestoreInput{Doc: mustParseDoc(t, string(encoded)), Assets: map[string]canvasdoc.RestoredAsset{hashOf["90451"]: {ID: "808", URL: "/files/new"}}})
	data, _ := json.Marshal(restoredData(t, p, "n2"))
	if !strings.Contains(string(data), "/files/new") || !strings.Contains(string(data), `"inMs":1200`) {
		t.Fatalf("restore: %s", data)
	}
}
