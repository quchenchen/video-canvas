package model

import "time"

// MePeriodReq 描述统计周期及用于分桶的时区。
type MePeriodReq struct {
	Period string `form:"period" binding:"required"`
	Year   int    `form:"year"`
	TZ     string `form:"tz" binding:"max=128"`
}

// MePeriodUsageReq 使用汇总的统计时刻重建周期或单个时间桶。
type MePeriodUsageReq struct {
	MePeriodReq
	AsOf   time.Time `form:"as_of" binding:"required" time_format:"2006-01-02T15:04:05.999999999Z07:00"`
	Bucket *int      `form:"bucket"`
}

// MePeriodCounts 汇总生成任务提交次数及结算积分。
type MePeriodCounts struct {
	Count   int   `json:"count"`
	Image   int   `json:"image"`
	Video   int   `json:"video"`
	Audio   int   `json:"audio"`
	Text    int   `json:"text"`
	Credits int64 `json:"credits"`
}

// MePeriodBucket 记录一个左闭右开的时间桶及其统计结果。
type MePeriodBucket struct {
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
	MePeriodCounts
}

// MePeriodView 包含周期边界、时间桶和可选年份。
type MePeriodView struct {
	TZ           string           `json:"tz"`
	AsOf         time.Time        `json:"as_of"`
	Start        time.Time        `json:"start"`
	End          time.Time        `json:"end"`
	Years        []int            `json:"years"`
	TotalCredits int64            `json:"total_credits"`
	Buckets      []MePeriodBucket `json:"buckets"`
}

// MePeriodUsageView 包含同一数据库快照中的积分明细与周期汇总。
type MePeriodUsageView struct {
	ProjectCreditUsage
	Summary *MePeriodView `json:"summary"`
}
