// SPDX-License-Identifier: MIT-0
//
// The channel driver (docs/plugins/adapters.md, docs/api/plugin-adapter.yaml). Lavin calls
// /adapter/v1/<account>/... through this plugin's proxy. Each call is signed with the account's
// signing secret: HMAC-SHA256 over "v1:<ts>:<METHOD> <path and query>:<body>". The plugin checks it
// in constant time before it parses the body. An admin enters each account's secret on the settings
// page. This sample's "provider" only keeps the messages; a real driver would send them on.
package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
)

const maxAdapterBody = 2 << 20

func (p *plugin) adapterRoutes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST "+eventsPath, p.receiveEvent)
	mux.HandleFunc("GET /adapter/v1/{account}/health", p.signed(health))
	mux.HandleFunc("GET /adapter/v1/{account}/capabilities", p.signed(capabilities))
	mux.HandleFunc("POST /adapter/v1/{account}/channel/send", p.signed(p.send))
	return mux
}

type adapterCall func(w http.ResponseWriter, account string, body []byte)

func (p *plugin) signed(next adapterCall) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		account := r.PathValue("account")
		secret, ok := p.state.secret(account)
		if !ok {
			http.Error(w, "unknown account", http.StatusNotFound)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, maxAdapterBody+1))
		if err != nil || len(body) > maxAdapterBody {
			http.Error(w, "body too large", http.StatusRequestEntityTooLarge)
			return
		}
		if !hmacSigned(secret, r, body) {
			http.Error(w, "bad signature", http.StatusUnauthorized)
			return
		}
		next(w, account, body)
	}
}

// hmacSigned checks the signature over the request line exactly as sent (r.RequestURI).
func hmacSigned(secret string, r *http.Request, body []byte) bool {
	stamp := r.Header.Get("X-Lavin-Timestamp")
	if !fresh(stamp) {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("v1:" + stamp + ":" + r.Method + " " + r.RequestURI + ":"))
	mac.Write(body)
	expected := "v1=" + hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(r.Header.Get("X-Lavin-Signature")))
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("content-type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}

func health(w http.ResponseWriter, _ string, _ []byte) {
	writeJSON(w, map[string]any{"up": true})
}

func capabilities(w http.ResponseWriter, _ string, _ []byte) {
	writeJSON(w, map[string][]string{"channel": {"text"}})
}

type sendRequest struct {
	ClientMsgID string `json:"client_msg_id"`
	To          string `json:"to"`
	Text        string `json:"text"`
}

func (p *plugin) send(w http.ResponseWriter, account string, body []byte) {
	var message sendRequest
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields() // a file needs the `media` capability, which is not declared
	if err := decoder.Decode(&message); err != nil || message.ClientMsgID == "" || message.To == "" || message.Text == "" {
		http.Error(w, "bad message", http.StatusBadRequest)
		return
	}
	writeJSON(w, map[string]string{"provider_ref": p.state.send(account, message.ClientMsgID)})
}
