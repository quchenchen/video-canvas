package service_test

import (
	"context"
	"testing"
	"time"

	"video-canvas/internal/model"
)

func TestMePeriodWindows(t *testing.T) {
	for _, item := range []struct {
		period string
		year   int
		start  string
		count  int
	}{
		{"today", 0, "2026-10-09 00:00", 11},
		{"24h", 0, "2026-10-08 11:00", 24},
		{"week", 0, "2026-10-05 00:00", 5},
		{"month", 0, "2026-10-01 00:00", 9},
		{"30d", 0, "2026-09-09 11:00", 31},
		{"recent", 0, "2025-10-05 00:00", 370},
		{"year", 2025, "2025-01-01 00:00", 365},
	} {
		t.Run(item.period, func(t *testing.T) {
			env := newMeEnv(t)
			view, err := env.svc.PeriodSummary(context.Background(), meUID, &model.MePeriodReq{Period: item.period, Year: item.year, TZ: "Asia/Shanghai"})
			if err != nil {
				t.Fatal(err)
			}
			if view.Start.Format("2006-01-02 15:04") != item.start || len(view.Buckets) != item.count {
				t.Fatalf("%s has %d buckets", view.Start, len(view.Buckets))
			}
			if !view.Buckets[0].Start.Equal(view.Start) || !view.Buckets[len(view.Buckets)-1].End.Equal(view.End) {
				t.Fatal("buckets should cover the exact period")
			}
		})
	}
}

func TestMePeriodKeepsRepeatedHoursDistinct(t *testing.T) {
	env := newMeEnv(t)
	env.clock.add(time.Date(2026, 11, 1, 8, 15, 0, 0, time.UTC).Sub(env.clock.now()))
	view, err := env.svc.PeriodSummary(context.Background(), meUID, &model.MePeriodReq{Period: "today", TZ: "America/New_York"})
	if err != nil {
		t.Fatal(err)
	}
	first, second := view.Buckets[1].Start, view.Buckets[2].Start
	if first.Hour() != 1 || second.Hour() != 1 || second.Sub(first) != time.Hour || first.Format("-07:00") == second.Format("-07:00") {
		t.Fatalf("repeated hours lost: %s %s", first, second)
	}
}

func TestMePeriodMidnightTransitions(t *testing.T) {
	for _, item := range []struct {
		zone  string
		now   time.Time
		start string
	}{
		{"America/Sao_Paulo", time.Date(2018, 11, 4, 8, 0, 0, 0, time.UTC), "2018-11-04T01:00:00-02:00"},
		{"America/Havana", time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC), "2026-11-01T00:00:00-04:00"},
		{"Pacific/Apia", time.Date(2011, 12, 31, 8, 0, 0, 0, time.UTC), "2011-12-01T00:00:00-10:00"},
	} {
		t.Run(item.zone, func(t *testing.T) {
			env := newMeEnv(t)
			env.clock.add(item.now.Sub(env.clock.now()))
			period := "today"
			if item.zone == "Pacific/Apia" {
				period = "month"
			}
			view, err := env.svc.PeriodSummary(t.Context(), meUID, &model.MePeriodReq{Period: period, TZ: item.zone})
			if err != nil || view.Start.Format(time.RFC3339) != item.start {
				t.Fatalf("view = %+v, err = %v", view, err)
			}
			for _, bucket := range view.Buckets {
				if !bucket.End.After(bucket.Start) {
					t.Fatalf("invalid bucket: %+v", bucket)
				}
			}
		})
	}
}

func TestMePeriodHalfHourDST(t *testing.T) {
	for _, item := range []struct {
		name   string
		now    time.Time
		starts []string
	}{
		{"spring", time.Date(2026, 10, 3, 17, 15, 0, 0, time.UTC), []string{"00:00 +10:30", "01:00 +10:30", "02:30 +11:00", "03:00 +11:00", "04:00 +11:00"}},
		{"fall", time.Date(2026, 4, 4, 17, 45, 0, 0, time.UTC), []string{"00:00 +11:00", "01:00 +11:00", "01:30 +10:30", "02:00 +10:30", "03:00 +10:30", "04:00 +10:30"}},
	} {
		t.Run(item.name, func(t *testing.T) {
			env := newMeEnv(t)
			env.clock.add(item.now.Sub(env.clock.now()))
			req := model.MePeriodReq{Period: "today", TZ: "Australia/Lord_Howe"}
			view, err := env.svc.PeriodSummary(t.Context(), meUID, &req)
			if err != nil || len(view.Buckets) != len(item.starts) {
				t.Fatalf("today = %+v, err = %v", view, err)
			}
			for index, bucket := range view.Buckets {
				if got := bucket.Start.Format("15:04 -07:00"); got != item.starts[index] {
					t.Fatalf("bucket %d starts at %s, want %s", index, got, item.starts[index])
				}
			}
			req.Period = "24h"
			view, err = env.svc.PeriodSummary(t.Context(), meUID, &req)
			if err != nil || len(view.Buckets) != 24 {
				t.Fatalf("24h = %+v, err = %v", view, err)
			}
			for _, bucket := range view.Buckets {
				if bucket.End.Sub(bucket.Start) != time.Hour {
					t.Fatalf("not an elapsed hour: %+v", bucket)
				}
			}
		})
	}
}
