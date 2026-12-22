package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"runtime/debug"
	"time"

	"golang.org/x/oauth2"
)

var (
	gw2meURL = os.Getenv("GW2ME_URL")
	config   = oauth2.Config{
		ClientID:     os.Getenv("CLIENT_ID"),
		ClientSecret: os.Getenv("CLIENT_SECRET"),
		RedirectURL:  os.Getenv("REDIRECT_URI"),
		Scopes:       []string{"identify"},
		Endpoint: oauth2.Endpoint{
			AuthURL:   gw2meURL + "/oauth2/authorize",
			TokenURL:  gw2meURL + "/api/token",
			AuthStyle: authStyle(),
		},
	}

	// this adapter only handles one flow at a time
	state, verifier string
	token           *oauth2.Token
)

func authStyle() oauth2.AuthStyle {
	switch method := os.Getenv("AUTH_METHOD"); method {
	case "client_secret_basic":
		return oauth2.AuthStyleInHeader
	case "client_secret_post", "none":
		// without a secret this only sends the client_id
		return oauth2.AuthStyleInParams
	default:
		log.Fatalf("unsupported AUTH_METHOD %q", method)
		return 0
	}
}

func libraryVersion() string {
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, dep := range info.Deps {
			if dep.Path == "golang.org/x/oauth2" {
				return dep.Version
			}
		}
	}
	return "unknown"
}

func respond(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		log.Println(err)
	}
}

func fail(w http.ResponseWriter, err error) {
	log.Println(err)

	code := "adapter_error"
	var retrieveError *oauth2.RetrieveError
	if errors.As(err, &retrieveError) {
		code = retrieveError.ErrorCode
	}

	respond(w, http.StatusBadRequest, map[string]string{"error": code, "detail": err.Error()})
}

func login(w http.ResponseWriter, r *http.Request) {
	state, verifier, token = oauth2.GenerateVerifier(), oauth2.GenerateVerifier(), nil
	http.Redirect(w, r, config.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier)), http.StatusFound)
}

func callback(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()

	// the library does not handle the authorization response, this is up to the application
	if state == "" || query.Get("state") != state {
		fail(w, errors.New("state mismatch"))
		return
	}
	state = ""

	if code := query.Get("error"); code != "" {
		respond(w, http.StatusBadRequest, map[string]string{"error": code, "detail": query.Get("error_description")})
		return
	}

	var err error
	if token, err = config.Exchange(r.Context(), query.Get("code"), oauth2.VerifierOption(verifier)); err != nil {
		fail(w, err)
		return
	}

	user, err := fetchUser(r.Context())
	if err != nil {
		fail(w, err)
		return
	}

	respond(w, http.StatusOK, map[string]any{"token": token, "user": user})
}

func fetchUser(ctx context.Context) (user any, err error) {
	response, err := config.Client(ctx, token).Get(gw2meURL + "/api/user")
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("/api/user responded with %s", response.Status)
	}
	return user, json.NewDecoder(response.Body).Decode(&user)
}

func refresh(w http.ResponseWriter, r *http.Request) {
	if token == nil {
		fail(w, errors.New("no token"))
		return
	}

	// the library only refreshes expired tokens
	expired := *token
	expired.Expiry = time.Now().Add(-time.Hour)

	refreshed, err := config.TokenSource(r.Context(), &expired).Token()
	if err != nil {
		fail(w, err)
		return
	}

	token = refreshed
	respond(w, http.StatusOK, token)
}

func main() {
	http.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		respond(w, http.StatusOK, map[string]string{"version": libraryVersion()})
	})
	http.HandleFunc("GET /login", login)
	http.HandleFunc("GET /callback", callback)
	http.HandleFunc("POST /refresh", refresh)

	log.Fatal(http.ListenAndServe(":"+os.Getenv("PORT"), nil))
}
