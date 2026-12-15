// SPDX-License-Identifier: MIT-0
//
// ES256 with the standard library. The plugin signs one JWT, its client assertion for a token
// (private_key_jwt), and checks Lavin's context tokens and event signatures. Signatures are r‖s,
// 64 bytes.
package main

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"strings"
)

var b64 = base64.RawURLEncoding

func loadPrivateKey(data []byte) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, errors.New("client key: no PEM block")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok || key.Curve != elliptic.P256() {
		return nil, errors.New("client key: not EC P-256")
	}
	return key, nil
}

// thumbprint is the RFC 7638 key id under which Lavin's installer registered this key.
func thumbprint(key *ecdsa.PublicKey) (string, error) {
	public, err := key.ECDH()
	if err != nil {
		return "", err
	}
	point := public.Bytes() // 0x04 ‖ x ‖ y
	canonical := `{"crv":"P-256","kty":"EC","x":"` + b64.EncodeToString(point[1:33]) +
		`","y":"` + b64.EncodeToString(point[33:65]) + `"}`
	sum := sha256.Sum256([]byte(canonical))
	return b64.EncodeToString(sum[:]), nil
}

// jwk is one public key of Lavin's JWKS.
type jwk struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
	Kid string `json:"kid"`
}

func (k jwk) publicKey() (*ecdsa.PublicKey, error) {
	if k.Kty != "EC" || k.Crv != "P-256" {
		return nil, errors.New("not an EC P-256 key")
	}
	x, errX := b64.DecodeString(k.X)
	y, errY := b64.DecodeString(k.Y)
	if errX != nil || errY != nil || len(x) != 32 || len(y) != 32 {
		return nil, errors.New("bad key coordinates")
	}
	point := append(append([]byte{4}, x...), y...)
	if _, err := ecdh.P256().NewPublicKey(point); err != nil {
		return nil, err // not on the curve
	}
	return &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(x), Y: new(big.Int).SetBytes(y)}, nil
}

func signES256(key *ecdsa.PrivateKey, header, claims any) (string, error) {
	head, err := json.Marshal(header)
	if err != nil {
		return "", err
	}
	body, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	input := b64.EncodeToString(head) + "." + b64.EncodeToString(body)
	digest := sha256.Sum256([]byte(input))
	r, s, err := ecdsa.Sign(rand.Reader, key, digest[:])
	if err != nil {
		return "", err
	}
	signature := make([]byte, 64)
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return input + "." + b64.EncodeToString(signature), nil
}

func verifyES256(key *ecdsa.PublicKey, message, signature []byte) bool {
	if len(signature) != 64 {
		return false
	}
	digest := sha256.Sum256(message)
	r := new(big.Int).SetBytes(signature[:32])
	s := new(big.Int).SetBytes(signature[32:])
	return ecdsa.Verify(key, digest[:], r, s)
}

type jwtHeader struct {
	Alg string `json:"alg"`
	Kid string `json:"kid"`
	Typ string `json:"typ"`
}

// parseJWT checks an ES256 token's signature with the key its header names and returns the header
// and the raw claims. The caller checks the claims.
func parseJWT(token string, keyFor func(kid string) (*ecdsa.PublicKey, error)) (jwtHeader, []byte, error) {
	var header jwtHeader
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return header, nil, errors.New("not a JWT")
	}
	head, err := b64.DecodeString(parts[0])
	if err != nil || json.Unmarshal(head, &header) != nil || header.Alg != "ES256" {
		return header, nil, errors.New("not an ES256 JWT")
	}
	key, err := keyFor(header.Kid)
	if err != nil {
		return header, nil, err
	}
	signature, err := b64.DecodeString(parts[2])
	if err != nil || !verifyES256(key, []byte(parts[0]+"."+parts[1]), signature) {
		return header, nil, errors.New("bad signature")
	}
	claims, err := b64.DecodeString(parts[1])
	return header, claims, err
}
