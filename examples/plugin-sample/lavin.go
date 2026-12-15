// SPDX-License-Identifier: MIT-0
//
// Lavin's API as this plugin reaches it: through its own proxy (HTTP_PROXY, which Lavin sets and Go
// honours), with a token of its own Keycloak client. The token comes from client_credentials with a
// signed client assertion (private_key_jwt). The private key is a file that only this container
// gets. The JWKS at /api/v1/plugins/context-keys holds the public keys of Lavin's context tokens and
// event signatures.
package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

var errUnknownKey = errors.New("unknown signing key")

type lavin struct {
	cfg    config
	key    *ecdsa.PrivateKey
	kid    string
	client *http.Client

	tokenMu   sync.Mutex
	token     string
	expiresAt time.Time

	keysMu sync.Mutex
	keys   map[string]*ecdsa.PublicKey
	keysAt time.Time
}

func newLavin(cfg config) (*lavin, error) {
	data, err := os.ReadFile(cfg.keyFile)
	if err != nil {
		return nil, err
	}
	key, err := loadPrivateKey(data)
	if err != nil {
		return nil, err
	}
	kid, err := thumbprint(&key.PublicKey)
	if err != nil {
		return nil, err
	}
	client := &http.Client{
		Timeout: 10 * time.Second,
		// Lavin never redirects these calls; following one could leave the proxy's allow-list.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return &lavin{cfg: cfg, key: key, kid: kid, client: client, keys: map[string]*ecdsa.PublicKey{}}, nil
}

func (l *lavin) do(request *http.Request, out any) error {
	response, err := l.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("%s %s: %d", request.Method, request.URL.Path, response.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(out)
}

func (l *lavin) accessToken(ctx context.Context) (string, error) {
	l.tokenMu.Lock()
	defer l.tokenMu.Unlock()
	if l.token != "" && time.Now().Before(l.expiresAt) {
		return l.token, nil
	}
	now := time.Now().Unix()
	assertion, err := signES256(l.key,
		map[string]string{"alg": "ES256", "typ": "JWT", "kid": l.kid},
		map[string]any{"iss": l.cfg.clientID, "sub": l.cfg.clientID, "aud": l.cfg.issuer,
			"jti": rand.Text(), "iat": now, "exp": now + 60})
	if err != nil {
		return "", err
	}
	form := url.Values{
		"grant_type":            {"client_credentials"},
		"client_id":             {l.cfg.clientID},
		"client_assertion_type": {"urn:ietf:params:oauth:client-assertion-type:jwt-bearer"},
		"client_assertion":      {assertion},
	}
	endpoint := l.cfg.issuer + "/protocol/openid-connect/token"
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	request.Header.Set("content-type", "application/x-www-form-urlencoded")
	var answer struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := l.do(request, &answer); err != nil {
		return "", fmt.Errorf("token: %w", err)
	}
	l.token = answer.AccessToken
	l.expiresAt = time.Now().Add(time.Duration(max(answer.ExpiresIn-30, 10)) * time.Second)
	return l.token, nil
}

// get reads one JSON resource of Lavin's API with the plugin's own token.
func (l *lavin) get(ctx context.Context, path string, out any) error {
	token, err := l.accessToken(ctx)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, l.cfg.apiURL+path, nil)
	if err != nil {
		return err
	}
	request.Header.Set("authorization", "Bearer "+token)
	return l.do(request, out)
}

// publicKey returns the tenant key named kid; the JWKS is read again at most every 30 s.
func (l *lavin) publicKey(ctx context.Context, kid string) (*ecdsa.PublicKey, error) {
	l.keysMu.Lock()
	defer l.keysMu.Unlock()
	if key, ok := l.keys[kid]; ok {
		return key, nil
	}
	if time.Since(l.keysAt) < 30*time.Second {
		return nil, errUnknownKey
	}
	l.keysAt = time.Now()
	var set struct {
		Keys []jwk `json:"keys"`
	}
	if err := l.get(ctx, "/api/v1/plugins/context-keys", &set); err != nil {
		return nil, err
	}
	keys := map[string]*ecdsa.PublicKey{}
	for _, item := range set.Keys {
		if key, err := item.publicKey(); err == nil && item.Kid != "" {
			keys[item.Kid] = key
		}
	}
	l.keys = keys
	if key, ok := keys[kid]; ok {
		return key, nil
	}
	return nil, errUnknownKey
}
