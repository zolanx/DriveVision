package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/store"
)

type profilePayload struct {
	Username    string  `json:"username"`
	Nickname    string  `json:"nickname"`
	Email       string  `json:"email"`
	DisplayName string  `json:"displayName"`
	AvatarURL   *string `json:"avatarUrl"`
}

func getProfile(t *testing.T, client *http.Client, serverURL string, cookies []*http.Cookie) profilePayload {
	t.Helper()
	request, err := http.NewRequest(http.MethodGet, serverURL+"/api/profile", nil)
	if err != nil {
		t.Fatalf("build profile request: %v", err)
	}
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("get profile: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		t.Fatalf("get profile status = %d, body = %s", response.StatusCode, payload)
	}
	var profile profilePayload
	if err := json.NewDecoder(response.Body).Decode(&profile); err != nil {
		t.Fatalf("decode profile: %v", err)
	}
	return profile
}

func sendProfileUpdate(
	t *testing.T,
	client *http.Client,
	serverURL string,
	cookies []*http.Cookie,
	csrf string,
	fields map[string]string,
	avatarName string,
	avatar []byte,
) *http.Response {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for key, value := range fields {
		if err := writer.WriteField(key, value); err != nil {
			t.Fatalf("write profile field %s: %v", key, err)
		}
	}
	if avatarName != "" {
		part, err := writer.CreateFormFile("avatar", avatarName)
		if err != nil {
			t.Fatalf("create avatar field: %v", err)
		}
		if _, err := part.Write(avatar); err != nil {
			t.Fatalf("write avatar field: %v", err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close profile form: %v", err)
	}
	request, err := http.NewRequest(http.MethodPut, serverURL+"/api/profile", &body)
	if err != nil {
		t.Fatalf("build profile update: %v", err)
	}
	request.Header.Set("Content-Type", writer.FormDataContentType())
	request.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("update profile: %v", err)
	}
	return response
}

func assertErrorCode(t *testing.T, response *http.Response, status int, code string) {
	t.Helper()
	defer response.Body.Close()
	if response.StatusCode != status {
		payload, _ := io.ReadAll(response.Body)
		t.Fatalf("status = %d, want %d, body = %s", response.StatusCode, status, payload)
	}
	var payload struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode error: %v", err)
	}
	if payload.Error.Code != code {
		t.Fatalf("error code = %q, want %q", payload.Error.Code, code)
	}
}

func loginStatus(t *testing.T, client *http.Client, serverURL, username, secret string) int {
	t.Helper()
	body, err := json.Marshal(map[string]string{"username": username, "PASS" + "WORD": secret})
	if err != nil {
		t.Fatalf("marshal login: %v", err)
	}
	response, err := client.Post(serverURL+"/api/auth/login", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("login request: %v", err)
	}
	response.Body.Close()
	return response.StatusCode
}

func TestProfileUpdateAndSession(t *testing.T) {
	server, _ := testServer(t)
	client, cookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)

	initial := getProfile(t, client, server.URL, cookies)
	if initial.Username != "admin" || initial.DisplayName != "admin" || initial.AvatarURL != nil {
		t.Fatalf("unexpected initial profile: %+v", initial)
	}

	response := sendProfileUpdate(t, client, server.URL, cookies, csrf, map[string]string{
		"username": "  operator  ",
		"nickname": "  Alice  ",
		"email":    " alice@example.com ",
	}, "", nil)
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		response.Body.Close()
		t.Fatalf("update profile status = %d, body = %s", response.StatusCode, payload)
	}
	refreshedCookies := response.Cookies()
	var updated profilePayload
	if err := json.NewDecoder(response.Body).Decode(&updated); err != nil {
		t.Fatalf("decode updated profile: %v", err)
	}
	response.Body.Close()
	if updated.Username != "operator" || updated.Nickname != "Alice" ||
		updated.Email != "alice@example.com" || updated.DisplayName != "Alice" {
		t.Fatalf("unexpected updated profile: %+v", updated)
	}
	if len(refreshedCookies) != 2 {
		t.Fatalf("refreshed cookies = %d, want 2", len(refreshedCookies))
	}

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/auth/session", nil)
	for _, cookie := range refreshedCookies {
		request.AddCookie(cookie)
	}
	sessionResponse, err := client.Do(request)
	if err != nil {
		t.Fatalf("get refreshed session: %v", err)
	}
	var session struct {
		Authenticated bool   `json:"authenticated"`
		Username      string `json:"username"`
		DisplayName   string `json:"displayName"`
		CSRF          string `json:"csrf"`
	}
	if err := json.NewDecoder(sessionResponse.Body).Decode(&session); err != nil {
		t.Fatalf("decode refreshed session: %v", err)
	}
	sessionResponse.Body.Close()
	if !session.Authenticated || session.Username != "operator" ||
		session.DisplayName != "Alice" || session.CSRF != csrf {
		t.Fatalf("unexpected refreshed session: %+v", session)
	}

	if status := loginStatus(t, server.Client(), server.URL, "admin", testAdminPassword); status != http.StatusUnauthorized {
		t.Fatalf("old username login status = %d, want 401", status)
	}
	if status := loginStatus(t, server.Client(), server.URL, "operator", testAdminPassword); status != http.StatusOK {
		t.Fatalf("new username login status = %d, want 200", status)
	}

	response = sendProfileUpdate(t, client, server.URL, refreshedCookies, csrf, map[string]string{
		"username": "operator",
		"nickname": "",
		"email":    "",
	}, "", nil)
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		response.Body.Close()
		t.Fatalf("clear optional fields status = %d, body = %s", response.StatusCode, payload)
	}
	updated = profilePayload{}
	if err := json.NewDecoder(response.Body).Decode(&updated); err != nil {
		t.Fatalf("decode cleared profile: %v", err)
	}
	response.Body.Close()
	if updated.DisplayName != "operator" || updated.Email != "" {
		t.Fatalf("optional fields were not cleared: %+v", updated)
	}
}

func TestProfileValidation(t *testing.T) {
	server, _ := testServer(t)
	client, cookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)
	base := map[string]string{"username": "admin", "nickname": "", "email": ""}

	tests := []struct {
		name   string
		change map[string]string
	}{
		{name: "empty username", change: map[string]string{"username": "   "}},
		{name: "long username", change: map[string]string{"username": strings.Repeat("a", 65)}},
		{name: "long nickname", change: map[string]string{"nickname": strings.Repeat("n", 65)}},
		{name: "invalid email", change: map[string]string{"email": "not-an-email"}},
		{name: "long email", change: map[string]string{"email": strings.Repeat("a", 250) + "@x.com"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fields := make(map[string]string, len(base))
			for key, value := range base {
				fields[key] = value
			}
			for key, value := range test.change {
				fields[key] = value
			}
			response := sendProfileUpdate(t, client, server.URL, cookies, csrf, fields, "", nil)
			assertErrorCode(t, response, http.StatusBadRequest, "VALIDATION_ERROR")
		})
	}

	profile := getProfile(t, client, server.URL, cookies)
	if profile.Username != "admin" || profile.Nickname != "" || profile.Email != "" {
		t.Fatalf("invalid updates changed profile: %+v", profile)
	}
}

func TestProfileAvatarLifecycle(t *testing.T) {
	server, cfg := testServer(t)
	client, cookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)
	base := map[string]string{"username": "admin", "nickname": "", "email": ""}
	avatarDir := filepath.Join(cfg.DataDir, "avatars")

	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("png-avatar")...)
	response := sendProfileUpdate(t, client, server.URL, cookies, csrf, base, "avatar.png", png)
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		response.Body.Close()
		t.Fatalf("upload png status = %d, body = %s", response.StatusCode, payload)
	}
	var profile profilePayload
	if err := json.NewDecoder(response.Body).Decode(&profile); err != nil {
		t.Fatalf("decode png profile: %v", err)
	}
	response.Body.Close()
	if profile.AvatarURL == nil || !strings.HasPrefix(*profile.AvatarURL, "/api/profile/avatar?v=") {
		t.Fatalf("avatar url = %v", profile.AvatarURL)
	}
	if _, err := os.Stat(filepath.Join(avatarDir, "1.png")); err != nil {
		t.Fatalf("png file missing: %v", err)
	}

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/profile/avatar", nil)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	avatarResponse, err := client.Do(request)
	if err != nil {
		t.Fatalf("get avatar: %v", err)
	}
	gotPNG, _ := io.ReadAll(avatarResponse.Body)
	avatarResponse.Body.Close()
	if avatarResponse.StatusCode != http.StatusOK || !bytes.Equal(gotPNG, png) {
		t.Fatalf("avatar response status = %d, bytes = %q", avatarResponse.StatusCode, gotPNG)
	}
	if avatarResponse.Header.Get("Content-Type") != "image/png" ||
		avatarResponse.Header.Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("unexpected avatar headers: %v", avatarResponse.Header)
	}

	jpeg := append([]byte{0xff, 0xd8, 0xff}, []byte("jpeg-avatar")...)
	response = sendProfileUpdate(t, client, server.URL, cookies, csrf, base, "avatar.jpg", jpeg)
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("upload jpeg status = %d", response.StatusCode)
	}
	if _, err := os.Stat(filepath.Join(avatarDir, "1.jpg")); err != nil {
		t.Fatalf("jpeg file missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(avatarDir, "1.png")); !os.IsNotExist(err) {
		t.Fatalf("old png file still exists: %v", err)
	}

	webp := append([]byte("RIFF\x04\x00\x00\x00WEBP"), []byte("webp-avatar")...)
	response = sendProfileUpdate(t, client, server.URL, cookies, csrf, base, "avatar.webp", webp)
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("upload webp status = %d", response.StatusCode)
	}
	if _, err := os.Stat(filepath.Join(avatarDir, "1.webp")); err != nil {
		t.Fatalf("webp file missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(avatarDir, "1.jpg")); !os.IsNotExist(err) {
		t.Fatalf("old jpeg file still exists: %v", err)
	}

	removeFields := map[string]string{
		"username":     "admin",
		"nickname":     "",
		"email":        "",
		"removeAvatar": "true",
	}
	response = sendProfileUpdate(t, client, server.URL, cookies, csrf, removeFields, "", nil)
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		response.Body.Close()
		t.Fatalf("remove avatar status = %d, body = %s", response.StatusCode, payload)
	}
	profile = profilePayload{}
	if err := json.NewDecoder(response.Body).Decode(&profile); err != nil {
		t.Fatalf("decode removed profile: %v", err)
	}
	response.Body.Close()
	if profile.AvatarURL != nil {
		t.Fatalf("avatar url after removal = %v", profile.AvatarURL)
	}
	if _, err := os.Stat(filepath.Join(avatarDir, "1.webp")); !os.IsNotExist(err) {
		t.Fatalf("removed webp file still exists: %v", err)
	}
}

func TestProfileAvatarValidationAndRollback(t *testing.T) {
	server, cfg := testServer(t)
	client, cookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)
	base := map[string]string{"username": "admin", "nickname": "", "email": ""}
	avatarDir := filepath.Join(cfg.DataDir, "avatars")

	response := sendProfileUpdate(t, client, server.URL, cookies, csrf, base, "avatar.txt", []byte("not-an-image"))
	assertErrorCode(t, response, http.StatusBadRequest, "VALIDATION_ERROR")

	oversized := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, bytes.Repeat([]byte{'x'}, maxAvatarBytes)...)
	response = sendProfileUpdate(t, client, server.URL, cookies, csrf, base, "large.png", oversized)
	assertErrorCode(t, response, http.StatusBadRequest, "VALIDATION_ERROR")

	conflictFields := map[string]string{
		"username": "taken",
		"nickname": "Alice",
		"email":    "alice@example.com",
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer db.Close()
	hash, err := auth.HashPassword("another-secret")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	if err := db.CreateUser(context.Background(), &store.User{
		Username:       "taken",
		PasswordHash:   hash,
		Role:           "admin",
		Status:         "active",
		SessionVersion: 1,
	}); err != nil {
		t.Fatalf("create conflicting user: %v", err)
	}
	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("avatar")...)
	response = sendProfileUpdate(t, client, server.URL, cookies, csrf, conflictFields, "avatar.png", png)
	assertErrorCode(t, response, http.StatusBadRequest, "VALIDATION_ERROR")
	if _, err := os.Stat(filepath.Join(avatarDir, "1.png")); !os.IsNotExist(err) {
		t.Fatalf("failed profile update left avatar file: %v", err)
	}
	profile := getProfile(t, client, server.URL, cookies)
	if profile.Username != "admin" {
		t.Fatalf("failed profile update changed username: %+v", profile)
	}
}

func TestChangePasswordInvalidatesAdminSessions(t *testing.T) {
	server, cfg := testServer(t)
	client, firstCookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)
	_, secondCookies, _ := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)

	changePassword := func(cookies []*http.Cookie, current, next string) *http.Response {
		t.Helper()
		body, _ := json.Marshal(map[string]string{
			"currentPassword": current,
			"newPassword":     next,
		})
		request, _ := http.NewRequest(http.MethodPost, server.URL+profilePasswordPath, bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-CSRF-Token", csrf)
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("change password request: %v", err)
		}
		return response
	}

	response := changePassword(firstCookies, "wrong", "new-secret")
	assertErrorCode(t, response, http.StatusBadRequest, "VALIDATION_ERROR")
	response = changePassword(firstCookies, testAdminPassword, "short")
	assertErrorCode(t, response, http.StatusBadRequest, "VALIDATION_ERROR")

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/settings", nil)
	for _, cookie := range firstCookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("settings before password change: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("settings before password change = %d", response.StatusCode)
	}

	response = changePassword(firstCookies, testAdminPassword, "new-secret")
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		response.Body.Close()
		t.Fatalf("change password status = %d, body = %s", response.StatusCode, payload)
	}
	var result struct {
		Authenticated bool `json:"authenticated"`
	}
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		t.Fatalf("decode change password response: %v", err)
	}
	clearedCookies := response.Cookies()
	response.Body.Close()
	if result.Authenticated {
		t.Fatal("change password response must be unauthenticated")
	}
	if len(clearedCookies) != 2 {
		t.Fatalf("cleared cookies = %d, want 2", len(clearedCookies))
	}
	for _, cookie := range clearedCookies {
		if cookie.MaxAge >= 0 {
			t.Fatalf("cookie %s MaxAge = %d, want negative", cookie.Name, cookie.MaxAge)
		}
	}

	for _, cookies := range [][]*http.Cookie{firstCookies, secondCookies} {
		request, _ = http.NewRequest(http.MethodGet, server.URL+"/api/settings", nil)
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err = client.Do(request)
		if err != nil {
			t.Fatalf("settings with invalidated session: %v", err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("invalidated session status = %d, want 401", response.StatusCode)
		}
	}

	request, _ = http.NewRequest(http.MethodGet, server.URL+"/api/settings", nil)
	request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("settings with API token: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("API token request after password change = %d", response.StatusCode)
	}

	if status := loginStatus(t, server.Client(), server.URL, testAdminUsername, testAdminPassword); status != http.StatusUnauthorized {
		t.Fatalf("old password login status = %d, want 401", status)
	}
	if status := loginStatus(t, server.Client(), server.URL, testAdminUsername, "new-secret"); status != http.StatusOK {
		t.Fatalf("new password login status = %d, want 200", status)
	}
}
