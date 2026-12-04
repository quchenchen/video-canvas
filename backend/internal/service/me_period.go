package service

import (
	"context"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
)

type mePeriodWindow struct {
	start     time.Time
	end       time.Time
	hourly    bool
	wallClock bool
}

// PeriodSummary 按所选周期和时区统计生成次数与结算积分。
func (s *MeService) PeriodSummary(ctx context.Context, userID uint64, req *model.MePeriodReq) (*model.MePeriodView, error) {
	now := s.Now().Truncate(time.Microsecond)
	window, years, err := s.mePeriodBounds(ctx, userID, req, now)
	if err != nil {
		return nil, err
	}
	buckets := mePeriodBuckets(window)
	counts, err := s.Repo.PeriodCounts(ctx, userID, buckets)
	if err != nil {
		return nil, err
	}
	return mePeriodView(window, now, years, buckets, counts), nil
}

func mePeriodView(window mePeriodWindow, asOf time.Time, years []int, buckets []model.MePeriodBucket, counts map[int]model.MePeriodCounts) *model.MePeriodView {
	view := &model.MePeriodView{
		TZ: window.end.Location().String(), AsOf: asOf.UTC(), Start: window.start, End: window.end,
		Years: years, Buckets: buckets,
	}
	for index, count := range counts {
		view.Buckets[index].MePeriodCounts = count
		view.TotalCredits += count.Credits
	}
	return view
}

// PeriodUsage 根据汇总时刻重建统计范围并返回模型积分明细。
func (s *MeService) PeriodUsage(ctx context.Context, userID uint64, req *model.MePeriodUsageReq) (*model.MePeriodUsageView, error) {
	if req.AsOf.IsZero() || req.AsOf.After(s.Now()) {
		return nil, errcode.ErrInvalidParams.WithMsg("统计时刻无效")
	}
	window, years, err := s.mePeriodBounds(ctx, userID, &req.MePeriodReq, req.AsOf)
	if err != nil {
		return nil, err
	}
	buckets := mePeriodBuckets(window)
	from, to := window.start, window.end
	if req.Bucket != nil {
		index := *req.Bucket
		if index < 0 || index >= len(buckets) {
			return nil, errcode.ErrInvalidParams.WithMsg("统计时段超出范围")
		}
		from, to = buckets[index].Start, buckets[index].End
	}
	counts, usage, err := s.Repo.PeriodUsageSnapshot(ctx, userID, buckets, from, to)
	if err != nil {
		return nil, err
	}
	return &model.MePeriodUsageView{
		ProjectCreditUsage: *usage,
		Summary:            mePeriodView(window, req.AsOf, years, buckets, counts),
	}, nil
}

func (s *MeService) mePeriodBounds(ctx context.Context, userID uint64, req *model.MePeriodReq, asOf time.Time) (mePeriodWindow, []int, error) {
	user, err := s.loadUser(ctx, userID)
	if err != nil {
		return mePeriodWindow{}, nil, err
	}
	loc := activityLocation(req.TZ)
	now := asOf.In(loc)
	today := periodDayStart(now.Year(), now.Month(), now.Day(), loc)
	firstYear := min(user.CreatedAt.In(loc).Year(), now.Year())
	years := make([]int, 0, now.Year()-firstYear+1)
	for year := firstYear; year <= now.Year(); year++ {
		years = append(years, year)
	}
	window, err := mePeriodRange(req, now, today, firstYear)
	return window, years, err
}

func mePeriodRange(req *model.MePeriodReq, now, today time.Time, firstYear int) (mePeriodWindow, error) {
	window := mePeriodWindow{end: now}
	switch req.Period {
	case "today":
		window.start, window.hourly, window.wallClock = today, true, true
	case "24h":
		window.start, window.hourly = now.Add(-24*time.Hour), true
	case "week":
		window.start = shiftPeriodDay(today, -((int(today.Weekday()) + 6) % 7))
	case "month":
		window.start = periodDayStart(now.Year(), now.Month(), 1, now.Location())
	case "30d":
		window.start = now.Add(-30 * 24 * time.Hour)
	case "recent":
		window.start = shiftPeriodDay(today, -52*7-int(today.Weekday()))
	case "year":
		if req.Year < firstYear || req.Year > now.Year() {
			return window, errcode.ErrInvalidParams.WithMsg("年份超出范围")
		}
		window.start = periodDayStart(req.Year, time.January, 1, now.Location())
		if req.Year < now.Year() {
			window.end = periodDayStart(req.Year+1, time.January, 1, now.Location())
		}
	default:
		return window, errcode.ErrInvalidParams.WithMsg("统计周期无效")
	}
	return window, nil
}

func periodDayStart(year int, month time.Month, day int, loc *time.Location) time.Time {
	civil := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	start := time.Date(year, month, day, 0, 0, 0, 0, loc)
	if civil.Format(activityDateLayout) > start.Format(activityDateLayout) {
		_, boundary := start.ZoneBounds()
		return boundary.In(loc)
	}
	_, boundary := start.Add(-time.Nanosecond).ZoneBounds()
	if !boundary.IsZero() && boundary.Before(start) && boundary.In(loc).Format(activityDateLayout) == civil.Format(activityDateLayout) {
		return boundary.In(loc)
	}
	return start
}

func shiftPeriodDay(at time.Time, days int) time.Time {
	year, month, day := at.Date()
	return periodDayStart(year, month, day+days, at.Location())
}

func mePeriodBuckets(window mePeriodWindow) []model.MePeriodBucket {
	buckets := []model.MePeriodBucket{}
	for start := window.start; start.Before(window.end); {
		end := start.Add(time.Hour)
		if window.wallClock {
			end = nextLocalHour(start)
		} else if !window.hourly {
			end = shiftPeriodDay(start, 1)
		}
		if end.After(window.end) {
			end = window.end
		}
		buckets = append(buckets, model.MePeriodBucket{Start: start, End: end})
		start = end
	}
	return buckets
}

func nextLocalHour(start time.Time) time.Time {
	intoHour := time.Duration(start.Minute())*time.Minute + time.Duration(start.Second())*time.Second + time.Duration(start.Nanosecond())
	end := start.Add(time.Hour - intoHour)
	_, transition := start.ZoneBounds()
	if transition.After(start) && transition.Before(end) {
		return transition
	}
	return end
}
