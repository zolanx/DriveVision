package diagnostics

import (
	"regexp"
	"sort"
	"strings"
)

const redacted = "[REDACTED]"

var (
	jsonSecretPattern    = regexp.MustCompile(`(?i)("(?:[a-z0-9_-]*(?:token|csrf|secret|password|passwd|cookie|authorization|webhook|apikey|api[_-]?key)[a-z0-9_-]*)"\s*:\s*)"[^"]*"`)
	querySecretPattern   = regexp.MustCompile(`(?i)([?&](?:code|token|csrf|secret|password|passwd|key|webhook|access[_-]?token)=)([^&\s"']+)`)
	assignSecretPattern  = regexp.MustCompile(`(?i)\b([a-z0-9_.-]*(?:token|csrf|secret|password|passwd|apikey|api[_-]?key|access[_-]?key))\s*=\s*([^\s&,;]+)`)
	headerSecretPattern  = regexp.MustCompile(`(?i)\b(authorization|cookie|set-cookie|x-csrf-token)\s*[:=]\s*([^\r\n]+)`)
	bearerPattern        = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[a-z0-9._~+/=-]+`)
	hexSecretPattern     = regexp.MustCompile(`\b[0-9a-fA-F]{32,}\b`)
	urlCredentialPattern = regexp.MustCompile(`(https?://)([^/\s:@]+):([^/\s@]+)@`)
	jwtPattern           = regexp.MustCompile(`\beyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\b`)
)

// SanitizeText removes known secret values and common credential shapes from
// a single log line.
func SanitizeText(text string, sensitive []string) string {
	values := append([]string(nil), sensitive...)
	sort.Slice(values, func(left, right int) bool { return len(values[left]) > len(values[right]) })
	for _, value := range values {
		value = strings.TrimSpace(value)
		if len(value) >= 8 {
			text = strings.ReplaceAll(text, value, redacted)
		}
	}
	text = jsonSecretPattern.ReplaceAllString(text, `${1}"`+redacted+`"`)
	text = querySecretPattern.ReplaceAllString(text, `${1}`+redacted)
	text = assignSecretPattern.ReplaceAllString(text, `=`+redacted)
	text = headerSecretPattern.ReplaceAllString(text, `${1}: `+redacted)
	text = bearerPattern.ReplaceAllStringFunc(text, func(match string) string {
		fields := strings.Fields(match)
		if len(fields) == 0 {
			return redacted
		}
		return fields[0] + " " + redacted
	})
	text = jwtPattern.ReplaceAllString(text, redacted)
	text = urlCredentialPattern.ReplaceAllString(text, `${1}`+redacted+`@`)
	text = hexSecretPattern.ReplaceAllString(text, redacted)
	return text
}
