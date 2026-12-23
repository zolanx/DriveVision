package domain

import (
	"fmt"
	"strconv"
	"strings"
	"unicode"
)

var directoryFilterFields = map[string]bool{
	"media_type": true, "restricted": true, "genre_ids": true,
	"original_language": true, "country": true, "release_year": true,
}

type DirectoryRuleNode struct {
	Name     string
	Filters  map[string]string
	Children []*DirectoryRuleNode
}

func ParseDirectoryRules(text string) ([]*DirectoryRuleNode, error) {
	root := &DirectoryRuleNode{}
	stack := []*DirectoryRuleNode{root}
	indents := []int{-1}
	for index, raw := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		line := stripYAMLComment(raw)
		if strings.TrimSpace(line) == "" {
			continue
		}
		leading := line[:len(line)-len(strings.TrimLeft(line, " \t"))]
		if strings.Contains(leading, "\t") {
			return nil, fmt.Errorf("第 %d 行不能使用 Tab 缩进。", index+1)
		}
		indent := len(leading)
		trimmed := strings.TrimSpace(line)
		key, value, ok := splitYAMLKeyValue(trimmed)
		if !ok || key == "" {
			return nil, fmt.Errorf("第 %d 行不是合法的 YAML 键值。", index+1)
		}
		for len(indents) > 1 && indent <= indents[len(indents)-1] {
			stack = stack[:len(stack)-1]
			indents = indents[:len(indents)-1]
		}
		parent := stack[len(stack)-1]
		if directoryFilterFields[key] {
			if parent == root {
				return nil, fmt.Errorf("第 %d 行的过滤字段必须位于目录节点下。", index+1)
			}
			if err := validateDirectoryFilter(key, value); err != nil {
				return nil, fmt.Errorf("第 %d 行：%w", index+1, err)
			}
			if parent.Filters == nil {
				parent.Filters = map[string]string{}
			}
			parent.Filters[key] = value
			continue
		}
		name := unquoteYAML(key)
		if err := validateDirectorySegment(name); err != nil {
			return nil, fmt.Errorf("第 %d 行：%w", index+1, err)
		}
		node := &DirectoryRuleNode{Name: name}
		parent.Children = append(parent.Children, node)
		stack = append(stack, node)
		indents = append(indents, indent)
	}
	if len(root.Children) == 0 {
		return nil, fmt.Errorf("目录规则不能为空。")
	}
	return root.Children, nil
}

func ResolveDirectoryPath(rulesYAML string, detail *MetadataDetail) (string, error) {
	if detail == nil {
		return "", NewError("CATEGORY_UNRESOLVED", "缺少媒体元数据，无法计算目录。")
	}
	rules, err := ParseDirectoryRules(rulesYAML)
	if err != nil {
		return "", NewError("CATEGORY_UNRESOLVED", "目录规则无法解析："+err.Error())
	}
	if path, ok := matchDirectoryRules(rules, detail, nil); ok {
		return strings.Join(path, "/"), nil
	}
	return "", NewError("CATEGORY_UNRESOLVED", "没有匹配的媒体库目录规则。")
}

func matchDirectoryRules(nodes []*DirectoryRuleNode, detail *MetadataDetail, prefix []string) ([]string, bool) {
	for _, node := range nodes {
		if !directoryFiltersMatch(node.Filters, detail) {
			continue
		}
		next := append(append([]string{}, prefix...), node.Name)
		if len(node.Children) == 0 {
			return next, true
		}
		if path, ok := matchDirectoryRules(node.Children, detail, next); ok {
			return path, true
		}
	}
	return nil, false
}

func directoryFiltersMatch(filters map[string]string, detail *MetadataDetail) bool {
	for key, raw := range filters {
		values := splitRuleValues(raw)
		if len(values) == 0 {
			continue
		}
		switch key {
		case "media_type":
			if !containsFold(values, detail.MediaType) {
				return false
			}
		case "restricted":
			expected, err := strconv.ParseBool(values[0])
			if err != nil || expected != detail.Restricted {
				return false
			}
		case "genre_ids":
			matched := false
			for _, value := range values {
				id, err := strconv.Atoi(value)
				if err != nil {
					continue
				}
				for _, candidate := range detail.GenreIDs {
					if candidate == id {
						matched = true
						break
					}
				}
			}
			if !matched {
				return false
			}
		case "original_language":
			if detail.OriginalLanguage == nil || !containsFold(values, *detail.OriginalLanguage) {
				return false
			}
		case "country":
			matched := false
			for _, country := range detail.Countries {
				if containsFold(values, country) {
					matched = true
					break
				}
			}
			if !matched {
				return false
			}
		case "release_year":
			if detail.Year == nil || !yearMatchesRule(*detail.Year, values) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func yearMatchesRule(year int, values []string) bool {
	for _, value := range values {
		parts := strings.SplitN(value, "-", 2)
		if len(parts) == 1 {
			if parsed, err := strconv.Atoi(parts[0]); err == nil && parsed == year {
				return true
			}
			continue
		}
		start, errStart := strconv.Atoi(parts[0])
		end, errEnd := strconv.Atoi(parts[1])
		if errStart == nil && errEnd == nil && year >= start && year <= end {
			return true
		}
	}
	return false
}

func splitRuleValues(value string) []string {
	output := []string{}
	for _, part := range strings.Split(value, ",") {
		part = strings.TrimSpace(part)
		if part != "" {
			output = append(output, part)
		}
	}
	return output
}

func containsFold(values []string, target string) bool {
	target = strings.TrimSpace(target)
	for _, value := range values {
		if strings.EqualFold(strings.TrimSpace(value), target) {
			return true
		}
	}
	return false
}

func validateDirectoryFilter(key, value string) error {
	values := splitRuleValues(value)
	if len(values) == 0 {
		return fmt.Errorf("过滤字段 %s 缺少取值。", key)
	}
	switch key {
	case "media_type":
		for _, item := range values {
			if item != "movie" && item != "tv" {
				return fmt.Errorf("media_type 只能是 movie 或 tv。")
			}
		}
	case "restricted":
		if len(values) != 1 {
			return fmt.Errorf("restricted 只能是 true 或 false。")
		}
		if _, err := strconv.ParseBool(values[0]); err != nil {
			return fmt.Errorf("restricted 只能是 true 或 false。")
		}
	case "genre_ids":
		for _, item := range values {
			if _, err := strconv.Atoi(item); err != nil {
				return fmt.Errorf("genre_ids 必须是正整数。")
			}
		}
	case "original_language", "country":
		for _, item := range values {
			if len(item) > 16 {
				return fmt.Errorf("%s 取值过长。", key)
			}
		}
	case "release_year":
		for _, item := range values {
			parts := strings.SplitN(item, "-", 2)
			if len(parts) == 1 {
				if len(parts[0]) != 4 {
					return fmt.Errorf("release_year 必须是 YYYY 或 YYYY-YYYY。")
				}
				continue
			}
			if len(parts[0]) != 4 || len(parts[1]) != 4 {
				return fmt.Errorf("release_year 必须是 YYYY 或 YYYY-YYYY。")
			}
		}
	}
	return nil
}

func validateDirectorySegment(name string) error {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." {
		return fmt.Errorf("目录名不合法。")
	}
	if strings.ContainsAny(name, `/\`) || strings.Contains(name, "..") {
		return fmt.Errorf("目录名不能包含路径分隔符或 ..。")
	}
	for _, char := range name {
		if unicode.IsControl(char) {
			return fmt.Errorf("目录名不能包含控制字符。")
		}
	}
	return nil
}

func stripYAMLComment(line string) string {
	var quote rune
	for index, char := range line {
		if quote != 0 {
			if char == quote {
				quote = 0
			}
			continue
		}
		if char == '"' || char == '\'' {
			quote = char
			continue
		}
		if char == '#' && (index == 0 || unicode.IsSpace(rune(line[index-1]))) {
			return line[:index]
		}
	}
	return line
}

func splitYAMLKeyValue(line string) (string, string, bool) {
	var quote rune
	for index, char := range line {
		if quote != 0 {
			if char == quote {
				quote = 0
			}
			continue
		}
		if char == '"' || char == '\'' {
			quote = char
			continue
		}
		if char == ':' {
			return strings.TrimSpace(line[:index]), unquoteYAML(strings.TrimSpace(line[index+1:])), true
		}
	}
	return "", "", false
}

func unquoteYAML(value string) string {
	value = strings.TrimSpace(value)
	if len(value) >= 2 {
		if (value[0] == '"' && value[len(value)-1] == '"') || (value[0] == '\'' && value[len(value)-1] == '\'') {
			return value[1 : len(value)-1]
		}
	}
	return value
}
