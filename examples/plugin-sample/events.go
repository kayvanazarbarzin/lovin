// SPDX-License-Identifier: MIT-0
//
// POST /events/v1 (docs/plugins/events.md): Lavin's worker delivers the events this plugin
// subscribed to. The plugin checks two things before it parses the body: the timestamp is within
// 300 s, and the ES256 signature verifies. It uses the key Lavin names, over
// "v1:<ts>:<this client id>:POST /events/v1:<body>". A redelivery is acknowledged and dropped by
// event_id. A case event makes the plugin read that case through the API with its own token, for
// the case panel.
package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	eventsPath   = "/events/v1"
	maxEventBody = 1 << 20
	clockWindow  = 300
)

type event struct {
	EventID       string          `json:"event_id"`
	EventType     string          `json:"event_type"`
	OccurredAt    string          `json:"occurred_at"`
	AggregateType string          `json:"aggregate_type"`
	AggregateID   string          `json:"aggregate_id"`
	Payload       json.RawMessage `json:"payload"`
}

func (p *plugin) receiveEvent(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxEventBody+1))
	if err != nil || len(body) > maxEventBody {
		http.Error(w, "body too large", http.StatusRequestEntityTooLarge)
		return
	}
	if !p.eventSigned(r, body) {
		http.Error(w, "bad signature", http.StatusUnauthorized)
		return
	}
	var e event
	if err := json.Unmarshal(body, &e); err != nil || e.EventID == "" || e.AggregateID == "" {
		http.Error(w, "bad event", http.StatusBadRequest)
		return
	}
	if p.state.addEvent(e) {
		log.Printf("event %s %s", e.EventType, e.EventID)
		if strings.HasPrefix(e.EventType, "case.") {
			go p.readCase(e.AggregateID)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// fresh says whether a X-Lavin-Timestamp value is plain Unix seconds within the clock window.
func fresh(stamp string) bool {
	if stamp == "" || len(stamp) > 12 || strings.Trim(stamp, "0123456789") != "" {
		return false
	}
	seconds, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil {
		return false
	}
	age := time.Now().Unix() - seconds
	return age <= clockWindow && age >= -clockWindow
}

func (p *plugin) eventSigned(r *http.Request, body []byte) bool {
	stamp := r.Header.Get("X-Lavin-Timestamp")
	encoded, ok := strings.CutPrefix(r.Header.Get("X-Lavin-Signature"), "es256=")
	if !ok || !fresh(stamp) {
		return false
	}
	signature, err := b64.DecodeString(encoded)
	if err != nil {
		return false
	}
	key, err := p.lavin.publicKey(r.Context(), r.Header.Get("X-Lavin-Key-Id"))
	if err != nil {
		log.Printf("event key: %v", err)
		return false
	}
	message := "v1:" + stamp + ":" + p.cfg.clientID + ":POST " + eventsPath + ":" + string(body)
	return verifyES256(key, []byte(message), signature)
}

// readCase reads a case with the plugin's own token; Lavin answers only within its approved scope.
func (p *plugin) readCase(id string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var view caseView
	if err := p.lavin.get(ctx, "/api/v1/cases/"+url.PathEscape(id), &view); err != nil {
		log.Printf("reading case %s: %v", id, err)
		return
	}
	p.state.setCase(view)
}
