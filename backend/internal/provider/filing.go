package provider

import (
	"context"
	"fmt"
	"time"
)

// FilingGroup 是方舟素材组的查询结果。
type FilingGroup struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Type      string `json:"type"`
	Project   string `json:"project"`
	RequestID string `json:"request_id,omitempty"`
}

// FilingGroupPage 是一个项目和组类型下的素材组列表。
type FilingGroupPage struct {
	Items     []FilingGroup `json:"items"`
	NextToken string        `json:"next_token,omitempty"`
	RequestID string        `json:"request_id,omitempty"`
}

// FilingGroupCreator 创建方舟素材组并返回方舟生成的组 ID。
type FilingGroupCreator interface {
	CreateAssetGroup(context.Context, FilingTarget) (string, error)
}

// FilingAssetDetail 是方舟单图处理结果。
type FilingAssetDetail struct {
	Status    string
	Code      string
	RequestID string
}

// FilingError 记录允许公开的方舟错误信息及提交结果是否确定。
type FilingError struct {
	Action    string
	Code      string
	RequestID string
	HTTP      int
	Uncertain bool
	Retry     bool
	Delay     time.Duration
}

func (err *FilingError) Error() string {
	return fmt.Sprintf("方舟 %s: %s (HTTP %d, RequestId %s)", err.Action, err.Code, err.HTTP, err.RequestID)
}
