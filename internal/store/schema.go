package store

import (
	"context"
	"fmt"
	"io/fs"
	"sort"
	"strings"

	"github.com/zolanx/drivevision/migrations"
)

type SchemaState struct {
	Initialized bool
	Applied     []string
	Pending     []string
	Unknown     []string
}

// InspectSchema compares the embedded migrations known to this build with the
// migrations recorded in the database. It never modifies the database.
func (s *Store) InspectSchema(ctx context.Context) (SchemaState, error) {
	var state SchemaState
	known, err := s.knownMigrations()
	if err != nil {
		return state, err
	}
	knownSet := make(map[string]bool, len(known))
	for _, version := range known {
		knownSet[version] = true
	}
	if !s.DB.Migrator().HasTable("schema_migrations") {
		state.Pending = append(state.Pending, known...)
		return state, nil
	}
	state.Initialized = true
	column := "version"
	if !s.DB.Migrator().HasColumn("schema_migrations", "version") &&
		s.DB.Migrator().HasColumn("schema_migrations", "name") {
		column = "name"
	}
	rows, err := s.DB.WithContext(ctx).Raw("SELECT " + column + " FROM schema_migrations ORDER BY " + column).Rows()
	if err != nil {
		return state, fmt.Errorf("read schema_migrations: %w", err)
	}
	defer rows.Close()
	appliedSet := map[string]bool{}
	for rows.Next() {
		var version string
		if err := rows.Scan(&version); err != nil {
			return state, fmt.Errorf("scan schema_migrations: %w", err)
		}
		version = strings.TrimSpace(version)
		if version == "" {
			continue
		}
		state.Applied = append(state.Applied, version)
		appliedSet[version] = true
	}
	if err := rows.Err(); err != nil {
		return state, fmt.Errorf("iterate schema_migrations: %w", err)
	}
	for _, version := range known {
		if !appliedSet[version] {
			state.Pending = append(state.Pending, version)
		}
	}
	// Versions sort by prefix. Rows that precede the newest embedded migration
	// are legacy aliases from older releases; rows after it can only come from
	// a newer application that understands a schema this build does not.
	lastKnown := ""
	if len(known) > 0 {
		lastKnown = known[len(known)-1]
	}
	for _, version := range state.Applied {
		if knownSet[version] {
			continue
		}
		if lastKnown == "" || version > lastKnown {
			state.Unknown = append(state.Unknown, version)
		}
	}
	sort.Strings(state.Unknown)
	return state, nil
}

func (s *Store) knownMigrations() ([]string, error) {
	dialect := s.Dialect
	if dialect == "" {
		dialect = "sqlite"
	}
	entries, err := fs.ReadDir(migrations.Files, dialect)
	if err != nil {
		return nil, fmt.Errorf("read migrations: %w", err)
	}
	known := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		known = append(known, entry.Name())
	}
	sort.Strings(known)
	return known, nil
}
