package llmgateway

import "context"

// sessionKey 是 ctx 里存会话标识的键；零大小结构体，取值的开销可以忽略。
type sessionKey struct{}

// WithSession 把会话标识放进 ctx，网关会把它作为 X-Trace-Id 发给上游。
//
// 上游中转站按 (API Key, Model, Session ID) 把连续请求钉到同一个渠道账号，缓存命中靠这个；
// 自定义客户端不认 Claude Code 的 metadata.user_id，只认 X-Trace-Id。标识应该按「一次任务」给
// （短剧按 job、Agent 按 run），同一次任务的多次调用粘住同一个账号，前缀缓存才有机会命中。
// 传空串等于不设置。
func WithSession(ctx context.Context, id string) context.Context {
	if id == "" {
		return ctx
	}
	return context.WithValue(ctx, sessionKey{}, id)
}

// SessionFrom 取出 ctx 里的会话标识；没有时返回空串。
func SessionFrom(ctx context.Context) string {
	id, _ := ctx.Value(sessionKey{}).(string)
	return id
}
