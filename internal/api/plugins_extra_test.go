package api

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestListRepositoriesIncludesOfficialRepository(t *testing.T) {
	server, _ := testServer(t)
	client, cookies, _ := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/plugins/repositories", nil)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("list repositories: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("list repositories status: %d", response.StatusCode)
	}
	var payload struct {
		Repositories []struct {
			Owner    string `json:"owner"`
			Repo     string `json:"repo"`
			Official bool   `json:"official"`
		} `json:"repositories"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode repositories: %v", err)
	}
	if len(payload.Repositories) != 1 {
		t.Fatalf("got %d repositories, want 1", len(payload.Repositories))
	}
	repository := payload.Repositories[0]
	if repository.Owner != "zolanx" || repository.Repo != "DriveVision-Plugins" || !repository.Official {
		t.Fatalf("unexpected official repository: %+v", repository)
	}
}
