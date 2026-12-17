package domain

import (
	"net/http"
	"testing"
)

func TestErrorStatusMapping(t *testing.T) {
	tests := []struct {
		code   string
		status int
	}{
		{code: "VALIDATION_ERROR", status: http.StatusBadRequest},
		{code: "TMDB_NOT_CONFIGURED", status: http.StatusBadRequest},
		{code: "MEDIA_FILE_NOT_FOUND", status: http.StatusNotFound},
		{code: "DUPLICATE_SUBSCRIPTION", status: http.StatusConflict},
		{code: "TMDB_UPSTREAM_ERROR", status: http.StatusBadGateway},
		{code: "PROVIDER_NOT_SUPPORTED", status: http.StatusUnprocessableEntity},
	}
	for _, test := range tests {
		t.Run(test.code, func(t *testing.T) {
			if got := NewError(test.code, "test").Status; got != test.status {
				t.Fatalf("got status %d, want %d", got, test.status)
			}
		})
	}
}
