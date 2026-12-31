package domain

import "context"

// DeferredResource identifies a search result before a provider returns its links.
type DeferredResource struct {
	PluginID     string
	ID           string
	Site         string
	Binding      string
	Title        string
	MediaType    string
	TMDBID       int64
	Season       int
	Episodes     string
	Points       int
	QualityFirst bool
	Spent        int                                     `json:"-"`
	Resolve      func(context.Context) ([]string, error) `json:"-"`
	Report       func(context.Context, bool)             `json:"-"`
}

func (r *DeferredResource) Key() string {
	return HashString(r.PluginID + "\x00" + r.Site + "\x00" + r.ID)
}

func (r *DeferredResource) PaidLast() bool {
	return r != nil && r.Points > 0 && !r.QualityFirst
}

func (r *DeferredResource) CanResolve(span *string, missing []int) bool {
	if r.Resolve == nil || r.Report == nil {
		return false
	}
	if r.Points == 0 {
		return true
	}
	if r.TMDBID <= 0 {
		return false
	}
	if r.MediaType == "movie" {
		return true
	}
	if r.MediaType != "tv" || r.Season <= 0 || span == nil || !coverageRange.MatchString(*span) {
		return false
	}
	scope := ParseSeasonScope(r.Title + " " + *span)
	return (scope.AllSeasons || len(scope.Seasons) > 0) && CandidateMatchesSeason(r.Title, span, r.Season) && episodeCoverageRank(r.Title, span, r.Season, missing) > 0
}
