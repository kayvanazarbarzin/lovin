// SPDX-License-Identifier: MIT-0
//
// Everything the sample keeps, in memory and bounded. A restart forgets it: Lavin delivers new events
// again, and an admin enters the channel account secrets again. A real plugin keeps such secrets in
// a store of its own, outside this container.
package main

import (
	"crypto/rand"
	"sync"
	"time"
)

const (
	maxSeen     = 10_000
	maxEvents   = 500
	sessionLife = 30 * time.Minute
)

type caseView struct {
	ID     string `json:"id"`
	Number int    `json:"number"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

type session struct {
	slot    string
	record  string
	lang    string
	dir     string
	expires time.Time
}

type account struct {
	secret string
	sent   map[string]string // client_msg_id → provider_ref
}

type state struct {
	mu       sync.Mutex
	seen     map[string]time.Time
	events   []event
	cases    map[string]caseView
	used     map[string]time.Time // context token jti → its expiry
	sessions map[string]session
	accounts map[string]*account
}

func newState() *state {
	return &state{
		seen:     map[string]time.Time{},
		cases:    map[string]caseView{},
		used:     map[string]time.Time{},
		sessions: map[string]session{},
		accounts: map[string]*account{},
	}
}

// addEvent records an event once; false for a redelivery.
func (s *state) addEvent(e event) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.seen[e.EventID]; ok {
		return false
	}
	if len(s.seen) >= maxSeen {
		s.forgetOldest()
	}
	s.seen[e.EventID] = time.Now()
	s.events = append(s.events, e)
	if len(s.events) > maxEvents {
		s.events = s.events[len(s.events)-maxEvents:]
	}
	return true
}

func (s *state) forgetOldest() {
	var oldest string
	var at time.Time
	for id, seen := range s.seen {
		if oldest == "" || seen.Before(at) {
			oldest, at = id, seen
		}
	}
	delete(s.seen, oldest)
}

func (s *state) eventsOf(aggregateID string) []event {
	s.mu.Lock()
	defer s.mu.Unlock()
	var found []event
	for _, e := range s.events {
		if e.AggregateID == aggregateID {
			found = append(found, e)
		}
	}
	return found
}

func (s *state) setCase(view caseView) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cases[view.ID] = view
}

func (s *state) caseOf(id string) (caseView, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	view, ok := s.cases[id]
	return view, ok
}

// openSession spends a context token's jti once and returns a new session id.
func (s *state) openSession(jti string, expires time.Time, value session) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for id, until := range s.used {
		if until.Before(now) {
			delete(s.used, id)
		}
	}
	for id, open := range s.sessions {
		if open.expires.Before(now) {
			delete(s.sessions, id)
		}
	}
	if _, spent := s.used[jti]; spent {
		return "", false
	}
	s.used[jti] = expires
	id := rand.Text()
	value.expires = now.Add(sessionLife)
	s.sessions[id] = value
	return id, true
}

func (s *state) session(id, slot string) (session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	open, ok := s.sessions[id]
	if !ok || open.slot != slot || open.expires.Before(time.Now()) {
		return session{}, false
	}
	return open, true
}

func (s *state) setSecret(id, secret string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.accounts[id]; ok {
		existing.secret = secret
		return
	}
	s.accounts[id] = &account{secret: secret, sent: map[string]string{}}
}

func (s *state) secret(id string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	found, ok := s.accounts[id]
	if !ok {
		return "", false
	}
	return found.secret, true
}

type accountRow struct {
	ID   string
	Sent int
}

func (s *state) accountRows() []accountRow {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows := make([]accountRow, 0, len(s.accounts))
	for id, found := range s.accounts {
		rows = append(rows, accountRow{ID: id, Sent: len(found.sent)})
	}
	return rows
}

// send "delivers" one message once per client_msg_id and returns its provider reference.
func (s *state) send(accountID, clientMsgID string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	found := s.accounts[accountID]
	if ref, ok := found.sent[clientMsgID]; ok {
		return ref
	}
	ref := "sample-" + rand.Text()
	found.sent[clientMsgID] = ref
	return ref
}
