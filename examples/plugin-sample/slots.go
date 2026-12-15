// SPDX-License-Identifier: MIT-0
//
// UI slots (docs/plugins/ui-slots.md). Lavin frames /slots/<slot> from this plugin's own origin in a
// sandboxed iframe and hands the page a context token over a MessageChannel. The page posts the
// token once, in a form, to this server. The server checks the token's signature, type, issuer,
// audience, expiry and slot, refuses a token it has seen before, and answers with the slot's page.
// Later forms carry the plugin's own session id. The pages are rendered on the server: no script
// reads data, so no CORS is needed, and the CSP allows only this origin's script and style.
package main

import (
	"context"
	"crypto/ecdsa"
	"embed"
	"encoding/json"
	"errors"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"time"
)

const (
	contextType   = "lavin-plugin-context+jwt"
	contextIssuer = "urn:lavin:plugin-context"
	maxForm       = 16 << 10
)

//go:embed web
var web embed.FS

var (
	pages      = template.Must(template.ParseFS(web, "web/pages.html"))
	slots      = map[string]bool{"case.panel": true, "settings.section": true}
	assets     = map[string]string{"slot.js": "text/javascript", "slot.css": "text/css"}
	uuid       = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	errContext = errors.New("context token refused")
)

type pageData struct {
	Lang, Dir, Slot, WebOrigin, Session, Notice string
	Case                                        *caseView
	Events                                      []event
	Accounts                                    []accountRow
}

type contextClaims struct {
	Iss    string          `json:"iss"`
	Aud    json.RawMessage `json:"aud"`
	Sub    string          `json:"sub"`
	Slot   string          `json:"slot"`
	Record *struct {
		ID string `json:"id"`
	} `json:"record"`
	Exp int64  `json:"exp"`
	Iat int64  `json:"iat"`
	Jti string `json:"jti"`
}

func (p *plugin) uiRoutes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /slots/{slot}", p.shell)
	mux.HandleFunc("POST /slots/{slot}", p.openSlot)
	mux.HandleFunc("POST /slots/settings.section/accounts", p.saveAccount)
	mux.HandleFunc("GET /assets/{file}", asset)
	return p.withHeaders(mux)
}

func (p *plugin) withHeaders(next http.Handler) http.Handler {
	own, ancestors := "'self'", "'none'"
	if p.cfg.uiOrigin != "" {
		own = p.cfg.uiOrigin
	}
	if p.cfg.webOrigin != "" {
		ancestors = p.cfg.webOrigin
	}
	policy := "default-src 'none'; script-src " + own + "; style-src " + own + "; form-action " + own +
		"; base-uri 'none'; frame-ancestors " + ancestors
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("content-security-policy", policy)
		h.Set("x-content-type-options", "nosniff")
		h.Set("referrer-policy", "no-referrer")
		h.Set("cache-control", "no-store")
		h.Set("permissions-policy", "camera=(), microphone=(), geolocation=()")
		next.ServeHTTP(w, r)
	})
}

func asset(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("file")
	kind, ok := assets[name]
	content, err := web.ReadFile("web/" + name)
	if !ok || err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("content-type", kind+"; charset=utf-8")
	_, _ = w.Write(content)
}

func (p *plugin) html(w http.ResponseWriter, status int, name string, data pageData) {
	w.Header().Set("content-type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	if err := pages.ExecuteTemplate(w, name, data); err != nil {
		log.Printf("page %s: %v", name, err)
	}
}

func (p *plugin) shell(w http.ResponseWriter, r *http.Request) {
	slot := r.PathValue("slot")
	if !slots[slot] {
		http.NotFound(w, r)
		return
	}
	p.html(w, http.StatusOK, "shell", pageData{Lang: "fa", Dir: "rtl", Slot: slot, WebOrigin: p.cfg.webOrigin})
}

func refused(p *plugin, w http.ResponseWriter, reason error) {
	log.Printf("slot refused: %v", reason)
	p.html(w, http.StatusUnauthorized, "refused", pageData{Lang: "fa", Dir: "rtl"})
}

func choose(value, first, second string) string {
	if value == second {
		return second
	}
	return first
}

func (p *plugin) openSlot(w http.ResponseWriter, r *http.Request) {
	slot := r.PathValue("slot")
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	if !slots[slot] || r.ParseForm() != nil {
		http.NotFound(w, r)
		return
	}
	claims, err := p.checkContext(r.Context(), r.PostForm.Get("token"), slot)
	if err != nil {
		refused(p, w, err)
		return
	}
	open := session{slot: slot, lang: choose(r.PostForm.Get("locale"), "fa", "en"),
		dir: choose(r.PostForm.Get("dir"), "rtl", "ltr")}
	if claims.Record != nil {
		open.record = claims.Record.ID
	}
	id, ok := p.state.openSession(claims.Jti, time.Unix(claims.Exp, 0), open)
	if !ok {
		refused(p, w, errors.New("context token used before"))
		return
	}
	p.render(r.Context(), w, id, open, "")
}

func audienceIs(raw json.RawMessage, want string) bool {
	var one string
	if json.Unmarshal(raw, &one) == nil {
		return one == want
	}
	var many []string
	return json.Unmarshal(raw, &many) == nil && slices.Contains(many, want)
}

func (p *plugin) checkContext(ctx context.Context, token, slot string) (contextClaims, error) {
	var claims contextClaims
	keyFor := func(kid string) (*ecdsa.PublicKey, error) { return p.lavin.publicKey(ctx, kid) }
	header, raw, err := parseJWT(token, keyFor)
	if err != nil {
		return claims, err
	}
	if header.Typ != contextType || json.Unmarshal(raw, &claims) != nil {
		return claims, errContext
	}
	now := time.Now().Unix()
	if claims.Iss != contextIssuer || !audienceIs(claims.Aud, p.cfg.clientID) || claims.Slot != slot ||
		claims.Sub == "" || claims.Jti == "" || claims.Exp < now || claims.Iat > now+60 {
		return claims, errContext
	}
	return claims, nil
}

func (p *plugin) render(ctx context.Context, w http.ResponseWriter, id string, open session, notice string) {
	data := pageData{Lang: open.lang, Dir: open.dir, Slot: open.slot, Session: id, Notice: notice}
	if open.slot == "case.panel" {
		data.Events = p.state.eventsOf(open.record)
		if view, ok := p.caseFor(ctx, open.record); ok {
			data.Case = &view
		}
	} else {
		data.Accounts = p.state.accountRows()
	}
	p.html(w, http.StatusOK, open.slot, data)
}

// caseFor reads the record the page was opened for with the plugin's own token, unless an event
// already brought it.
func (p *plugin) caseFor(ctx context.Context, id string) (caseView, bool) {
	if view, ok := p.state.caseOf(id); ok || id == "" {
		return view, ok
	}
	var view caseView
	if err := p.lavin.get(ctx, "/api/v1/cases/"+url.PathEscape(id), &view); err != nil {
		log.Printf("reading case %s: %v", id, err)
		return view, false
	}
	p.state.setCase(view)
	return view, true
}

func (p *plugin) saveAccount(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	if r.ParseForm() != nil {
		http.Error(w, "bad form", http.StatusBadRequest)
		return
	}
	id := r.PostForm.Get("session")
	open, ok := p.state.session(id, "settings.section")
	if !ok {
		refused(p, w, errors.New("no settings session"))
		return
	}
	account, secret := r.PostForm.Get("account"), r.PostForm.Get("signing_secret")
	if !uuid.MatchString(account) || len(secret) < 16 || len(secret) > 200 {
		p.render(r.Context(), w, id, open, "شناسه‌ی حساب یا رمز امضا درست نیست.")
		return
	}
	p.state.setSecret(account, secret)
	p.render(r.Context(), w, id, open, "ذخیره شد.")
}
