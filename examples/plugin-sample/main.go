// SPDX-License-Identifier: MIT-0
//
// Sample Lavin plugin (T-549, ADR-012). It uses all four extension points with Go's standard
// library only: it reads Lavin's API with its own client token, receives signed events, serves a
// channel driver over the adapter contract, and shows two UI slot pages. Lavin reaches it only
// through its own proxy. It keeps everything in memory, because its root file system is read-only
// and it has no volume.
package main

import (
	"errors"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

type config struct {
	pluginID    string
	clientID    string
	apiURL      string
	issuer      string
	keyFile     string
	uiOrigin    string
	webOrigin   string
	uiPort      string
	adapterPort string
}

type plugin struct {
	cfg   config
	lavin *lavin
	state *state
}

func loadConfig() (config, error) {
	c := config{
		pluginID:    os.Getenv("LAVIN_PLUGIN_ID"),
		clientID:    os.Getenv("LAVIN_CLIENT_ID"),
		apiURL:      strings.TrimRight(os.Getenv("LAVIN_API_URL"), "/"),
		issuer:      strings.TrimRight(os.Getenv("LAVIN_OIDC_ISSUER"), "/"),
		keyFile:     os.Getenv("LAVIN_CLIENT_KEY_FILE"),
		uiOrigin:    os.Getenv("LAVIN_UI_ORIGIN"),
		webOrigin:   os.Getenv("LAVIN_WEB_ORIGIN"),
		uiPort:      envOr("LAVIN_UI_PORT", "8080"),
		adapterPort: envOr("LAVIN_ADAPTER_PORT", "8081"),
	}
	if c.clientID == "" || c.apiURL == "" || c.issuer == "" || c.keyFile == "" {
		return c, errors.New("LAVIN_CLIENT_ID, LAVIN_API_URL, LAVIN_OIDC_ISSUER and LAVIN_CLIENT_KEY_FILE are required")
	}
	return c, nil
}

func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func serve(port string, handler http.Handler) error {
	server := &http.Server{
		Addr:              ":" + port,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}
	return server.ListenAndServe()
}

func main() {
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	client, err := newLavin(cfg)
	if err != nil {
		log.Fatal(err)
	}
	p := &plugin{cfg: cfg, lavin: client, state: newState()}
	failed := make(chan error, 2)
	go func() { failed <- serve(cfg.uiPort, p.uiRoutes()) }()
	go func() { failed <- serve(cfg.adapterPort, p.adapterRoutes()) }()
	log.Printf("plugin %s: pages on :%s, adapter and events on :%s", cfg.pluginID, cfg.uiPort, cfg.adapterPort)
	log.Fatal(<-failed)
}
