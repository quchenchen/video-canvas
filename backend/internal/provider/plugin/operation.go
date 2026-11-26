package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/provider"
	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/provider/pluginmeta"
	"video-canvas/internal/provider/pluginproto"
)

// redactedSecret 是 DryRun 里代替凭证明文的占位符：DryRun 不解析凭证。
const redactedSecret = "***"

// operation 是一次 Executor 调用（Submit / Query / Cancel / Check / Import / DryRun）的执行上下文，不跨调用共享。
type operation struct {
	e     *Executor
	rt    *provider.ChannelRuntime
	model *provider.ModelSnapshot // Check / Import 为 nil
	task  provider.TaskRef
	base  *url.URL // 渠道 base_url
	trace *provider.Trace
	red   redactor

	input map[string]any    // 规范化后的输入（媒体字段是 asset id）；Check / Import 为 nil
	media map[string]uint64 // 已填写的媒体字段 → asset id，文件引用只能指向这里

	dryRun          bool
	secret          string
	secretLoaded    bool
	keyNames        []string                // 本次请求可用的 Key 凭证名（渠道启用 ∩ 模型白名单）；懒解析，nil 表示还没取
	channelKeyNames []string                // 渠道当前启用的全部 Key 凭证名；已绑定槽位要能越过白名单沿用
	keyName         string                  // 本次请求实际用的凭证名：冷却反馈要按它记
	inlineImages    []inlineImage           // 最近一次 image_json 响应解码出的图片，按 asset_index 排列，解析成功后才保存
	savedImages     map[int]provider.Output // 已保存的内联图片，按 asset_index 索引
	asset           *provider.Output        // 最近一次 binary 响应落库的素材，产物 {type:"asset"} 用它补全
}

// newOperation 校验渠道 base_url 并组装执行上下文。
func (e *Executor) newOperation(ctx context.Context, rt *provider.ChannelRuntime, ms *provider.ModelSnapshot, task provider.TaskRef) (*operation, error) {
	base, err := url.Parse(rt.Channel.BaseURL)
	if err != nil || base.Host == "" || (base.Scheme != "http" && base.Scheme != "https") || base.User != nil {
		return nil, terminalErr(codeInvalidSnapshot, fmt.Sprintf("渠道 %s 的 base_url 不合法", rt.Channel.Key), nil)
	}
	return &operation{e: e, rt: rt, model: ms, task: task, base: base, trace: provider.TraceFrom(ctx)}, nil
}

// setInput 登记规范化后的输入与其中的参考素材：o.media 的键是文件引用名 images.0 / videos.1 …，值是素材 id。
func (o *operation) setInput(input map[string]any) {
	o.input = input
	o.media = map[string]uint64{}
	if o.model == nil {
		return
	}
	// 任务输入是落库 JSON 解码来的，素材 id 是字符串或 float64，MediaRefs 已兼容
	for _, r := range modelcfg.MediaRefs(input) {
		o.media[r.Ref()] = r.ID
	}
}

// wantsCredentials 判断 ctx 里是否放 credentials：插件声明 auth: custom（自己签名）就直接提供。
// 不再有渠道级的“允许插件读取 Key”开关：插件都由管理员自己上传（设计决定，见 docs/design/渠道模型重构）。
func (o *operation) wantsCredentials() bool {
	return o.rt.Plugin.Meta.Auth.Type == pluginmeta.AuthCustom
}

// needsSecretUpfront 判断是否在调任何钩子之前就取 Key：meta 层面的注入方式需要 Key，或要放进 ctx.credentials。
// 提前取的好处是 Key 未设置时不白跑钩子；请求级 auth 临时要 Key 时再按需取。
func (o *operation) needsSecretUpfront() bool {
	switch o.rt.Plugin.Meta.Auth.Type {
	case pluginmeta.AuthBearer, pluginmeta.AuthHeader, pluginmeta.AuthQuery:
		return true
	}
	return o.wantsCredentials()
}

// loadSecret 取本次请求要用的渠道 Key 并登记脱敏；DryRun 不解析凭证，一律用 ***。
//
// 多 Key 渠道：任务已经绑定过槽位（task.KeySlot）就用同一把——提交、查询、取消必须同 Key，
// 否则上游按 Key 隔离时会查不到自己提交的任务；首次提交时按渠道轮转挑一把。
func (o *operation) loadSecret(ctx context.Context) (string, error) {
	if o.secretLoaded {
		return o.secret, nil
	}
	if o.dryRun {
		o.secret, o.secretLoaded = redactedSecret, true
		return o.secret, nil
	}
	if o.e.opts.Secrets == nil {
		return "", terminalErr(codeHostMisconfigured, "宿主未配置凭证解析器", nil)
	}
	names, err := o.resolveKeyNames(ctx)
	if err != nil {
		return "", err
	}
	// 已绑定的槽位优先于白名单：查询/取消必须沿用提交那把，否则上游按 Key 隔离时会查不到任务。
	// 只在它确实是渠道现存 Key 时才并回候选（已删槽位仍退回轮转，不报错）。
	pickFrom := names
	if bound := o.task.KeySlot; bound != "" && !containsName(names, bound) && containsName(o.channelKeyNames, bound) {
		pickFrom = append(append([]string(nil), names...), bound)
	}
	name := o.e.pools.get(o.rt.Channel.Key).pick(pickFrom, o.task.KeySlot, o.e.opts.Now())
	if name == "" {
		return "", terminalErr(codeSecretUnavailable, fmt.Sprintf("渠道 %s 没有可用的 Key", o.rt.Channel.Key), nil)
	}
	s, err := o.e.opts.Secrets.Get(ctx, name)
	if err != nil || s == "" {
		// 凭证取不到是配置问题，重试没有意义；错误信息只带渠道名，不带任何明文
		return "", terminalErr(codeSecretUnavailable, fmt.Sprintf("渠道 %s 的 Key 未设置或无法读取", o.rt.Channel.Key), redactError(err, o.red.str))
	}
	o.secret, o.secretLoaded, o.keyName = s, true, name
	o.red.add(s)
	return s, nil
}

// resolveKeyNames 解析本次请求可用的 Key 凭证名：真源是 Key 侧的「允许哪些模型」。
// 没实现 ModelSecretSlotResolver 的老宿主退回渠道全部 Key，行为与加多 Key 之前一致。
//
// 白名单为空（Key 侧没有一把声明过）时退回旧模型侧 key_slots，兼容存量配置；
// 白名单里的 Key 已被删除时报错，不静默回退到无权 Key。
// 任务已绑定的 KeySlot 与此无关：绑定那把即使不在白名单里，也要在 pick 时优先用（提交/查询/取消同 Key）。
func (o *operation) resolveKeyNames(ctx context.Context) ([]string, error) {
	if o.keyNames != nil {
		return o.keyNames, nil
	}
	var candidates []string
	if lister, ok := o.e.opts.Secrets.(provider.SecretSlotResolver); ok {
		names, err := lister.SecretSlots(ctx, o.rt.Channel.Key)
		if err != nil {
			return nil, terminalErr(codeSecretUnavailable, fmt.Sprintf("渠道 %s 的 Key 列表读取失败", o.rt.Channel.Key), redactError(err, o.red.str))
		}
		candidates = names
	}
	if len(candidates) == 0 {
		candidates = []string{model.ChannelSecretName(o.rt.Channel.Key)}
	}
	// channelKeyNames 是渠道全部 Key：已绑定槽位的任务即使不在白名单里也要沿用那一把
	o.channelKeyNames = candidates

	if o.model == nil {
		// Check / Import 没有模型上下文（渠道级连通性与素材导入），沿用渠道全部 Key
		o.keyNames = candidates
		return candidates, nil
	}
	modelKey, legacySlots := o.model.Key, o.model.KeySlots
	names, err := o.filterByModelKey(ctx, modelKey, legacySlots)
	if err != nil {
		return nil, err
	}
	o.keyNames = names
	return names, nil
}

// filterByModelKey 优先按 Key 侧白名单过滤（宿主实现 ModelSecretSlotResolver 时）；
// 否则沿用旧模型侧 key_slots——测试宿主与还没升级的调用方都走这条路。
func (o *operation) filterByModelKey(ctx context.Context, modelKey string, legacySlots []int) ([]string, error) {
	var names []string
	if resolver, ok := o.e.opts.Secrets.(provider.ModelSecretSlotResolver); ok {
		filtered, err := resolver.SecretSlotsForModel(ctx, o.rt.Channel.Key, modelKey, legacySlots)
		if err != nil {
			return nil, terminalErr(codeSecretUnavailable, fmt.Sprintf("渠道 %s 的 Key 列表读取失败", o.rt.Channel.Key), redactError(err, o.red.str))
		}
		names = filtered
	} else {
		names = o.filterByModelSlots(o.channelKeyNames, legacySlots)
	}
	if len(names) == 0 && (len(legacySlots) > 0 || modelKey != "") {
		return nil, terminalErr(codeSecretUnavailable,
			fmt.Sprintf("模型 %s 在渠道 %s 没有可用的 Key（Key 侧白名单未包含这个模型）", modelKey, o.rt.Channel.Key), nil)
	}
	return names, nil
}

// filterByModelSlots 按旧模型侧槽位白名单过滤候选 Key 名，保持渠道返回的顺序（槽位升序）。
// 只在宿主不实现 ModelSecretSlotResolver 时使用；白名单为空直接返回全部。
func (o *operation) filterByModelSlots(candidates []string, slots []int) []string {
	if len(slots) == 0 {
		return candidates
	}
	allowed := make(map[string]bool, len(slots))
	for _, slot := range slots {
		allowed[model.ChannelKeySecretName(o.rt.Channel.Key, slot)] = true
	}
	out := make([]string, 0, len(slots))
	for _, name := range candidates {
		if allowed[name] {
			out = append(out, name)
		}
	}
	return out
}

// containsName 判断凭证名列表里有没有指定名字。
func containsName(names []string, want string) bool {
	for _, n := range names {
		if n == want {
			return true
		}
	}
	return false
}

// coolKeyForStatus 按上游响应让本次用的 Key 冷却一段时间：429 限流退一阵，401/403 失效退久一点，
// 余额不足也先退（换一把可能还有额度）。单 Key 渠道冷却不影响正确性（pick 会回退到唯一一把）。
func (o *operation) coolKeyForStatus(status int, class provider.ErrorClass) {
	if o.keyName == "" || o.dryRun {
		return
	}
	var d time.Duration
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		d = keyCooldownAuth
	case status == http.StatusTooManyRequests:
		d = keyCooldownRateLimit
	case class == provider.ClassProviderBalance:
		d = keyCooldownBalance
	default:
		return
	}
	o.e.pools.get(o.rt.Channel.Key).cool(o.keyName, o.e.opts.Now().Add(d))
}

// Key 冷却时长：限流是短暂的，失效与余额问题要人去处理，退得久一些。
const (
	keyCooldownRateLimit = 30 * time.Second
	keyCooldownAuth      = 10 * time.Minute
	keyCooldownBalance   = 5 * time.Minute
)

// loadSecretKey 取渠道的 Secret Key（可选的第二凭证）并登记脱敏；没设置或取不到返回空串，不算错误。
func (o *operation) loadSecretKey(ctx context.Context) string {
	if o.dryRun {
		return redactedSecret
	}
	if o.e.opts.Secrets == nil {
		return ""
	}
	s, err := o.e.opts.Secrets.Get(ctx, model.ChannelSecretKeyName(o.rt.Channel.Key))
	if err != nil || s == "" {
		return ""
	}
	o.red.add(s)
	return s
}

// hookCtx 是传给钩子的 ctx（契约 §3），字段驼峰。
type hookCtx struct {
	Task        *hookTask        `json:"task,omitempty"`
	Model       *hookModel       `json:"model,omitempty"`
	Input       json.RawMessage  `json:"input,omitempty"`
	Channel     hookChannel      `json:"channel"`
	Prepared    json.RawMessage  `json:"prepared,omitempty"` // 只在 buildSubmitRequest 里出现（没有时是 null）
	Credentials *hookCredentials `json:"credentials,omitempty"`
	Now         int64            `json:"now"`
}

type hookTask struct {
	ID             uint64          `json:"id"`
	ProviderTaskID string          `json:"providerTaskId"`
	State          json.RawMessage `json:"state"`
}

type hookModel struct {
	Key           string `json:"key"`
	Kind          string `json:"kind"`
	UpstreamModel string `json:"upstreamModel"`
}

type hookChannel struct {
	BaseURL  string         `json:"baseUrl"`
	Settings map[string]any `json:"settings"`
}

type hookCredentials struct {
	APIKey    string `json:"apiKey"`
	SecretKey string `json:"secretKey,omitempty"` // 渠道设置了 Secret Key 才有
}

// buildCtx 组装钩子 ctx。任务类操作带 task / model / input；Check / Import 只有 channel、credentials、now。
// 参考素材数组（images / videos / audios）里的每个 id 换成文件引用字符串 "input:images.0"：
// 插件永远看不到 asset id，只能通过文件引用让宿主注入内容。
func (o *operation) buildCtx(ctx context.Context) (*hookCtx, error) {
	settings := o.rt.Channel.Settings
	if settings == nil {
		settings = map[string]any{}
	}
	hc := &hookCtx{Channel: hookChannel{BaseURL: o.rt.Channel.BaseURL, Settings: settings}, Now: o.e.opts.Now().Unix()}
	if o.wantsCredentials() {
		key, err := o.loadSecret(ctx)
		if err != nil {
			return nil, err
		}
		hc.Credentials = &hookCredentials{APIKey: key, SecretKey: o.loadSecretKey(ctx)}
	}
	if o.model == nil {
		return hc, nil
	}
	hc.Model = &hookModel{Key: o.model.Key, Kind: o.model.Kind, UpstreamModel: o.model.UpstreamModel}
	hc.Task = &hookTask{ID: o.task.ID, ProviderTaskID: o.task.ProviderTaskID, State: nonEmptyJSON(o.task.State)}
	in := make(map[string]any, len(o.input))
	for k, v := range o.input {
		in[k] = v
	}
	refs := map[string][]string{}
	for _, r := range modelcfg.MediaRefs(o.input) {
		refs[r.Key] = append(refs[r.Key], fileRefPrefix+r.Ref())
	}
	for _, m := range modelcfg.MediaKinds {
		if list, ok := refs[m.Key]; ok {
			in[m.Key] = list
		} else {
			delete(in, m.Key)
		}
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return nil, terminalErr(codeInvalidInput, "编码任务输入失败", err)
	}
	hc.Input = raw
	return hc, nil
}

// nonEmptyJSON 把空 RawMessage 规范成 nil（编码为 null）：空切片直接编码会得到非法 JSON。
func nonEmptyJSON(raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 {
		return nil
	}
	return raw
}

// errHookMissing 表示插件没有导出这个钩子；可选钩子据此走缺省行为，必需钩子由 require 转成插件级失败。
var errHookMissing = errors.New("插件没有实现该钩子")

// call 调用一个钩子，返回它的返回值 JSON（钩子返回 undefined / null 时是 "null"）。
// 第一个参数是 ctx，编码后不得超过 1MB；runner 的各种失败按契约 §8 映射成 *provider.Error，钩子缺失返回 errHookMissing。
func (o *operation) call(ctx context.Context, hook string, args ...any) (json.RawMessage, error) {
	if !o.e.loader.mayHave(o.rt.Plugin.SHA256, hook) {
		return nil, errHookMissing
	}
	encoded := make([]json.RawMessage, 0, len(args))
	for _, a := range args {
		b, err := json.Marshal(a)
		if err != nil {
			return nil, terminalErr(provider.CodePluginError, fmt.Sprintf("编码钩子 %s 的参数失败", hook), err)
		}
		encoded = append(encoded, b)
	}
	if len(encoded) > 0 && len(encoded[0]) > pluginproto.MaxPayloadBytes {
		return nil, terminalErr(provider.CodePluginError, fmt.Sprintf("钩子 %s 的 ctx 编码后超过 %d 字节", hook, pluginproto.MaxPayloadBytes), nil)
	}
	start := time.Now()
	resp, err := o.e.loader.call(ctx, o.rt, hook, encoded, o.e.opts.HookTimeout)
	out := &hookOutcome{duration: time.Since(start)}
	defer func() { recordHook(o.trace, &o.red, hook, encoded, out) }()
	if err != nil {
		out.err = o.runnerError(hook, err)
		return nil, out.err
	}
	out.result, out.logs = resp.Result, resp.Logs
	if resp.Error != nil {
		if resp.Error.Code == pluginproto.CodeHookMissing {
			out.err = errHookMissing
			return nil, errHookMissing
		}
		out.err = pluginFaultf("插件钩子 %s 执行失败（%s）：%s", hook, resp.Error.Code, o.red.str(resp.Error.Message))
		return nil, out.err
	}
	if len(resp.Result) == 0 {
		return json.RawMessage("null"), nil
	}
	return resp.Result, nil
}

// require 调用必需的钩子：插件没有实现它是插件级失败。
func (o *operation) require(ctx context.Context, hook string, args ...any) (json.RawMessage, error) {
	raw, err := o.call(ctx, hook, args...)
	if errors.Is(err, errHookMissing) {
		return nil, pluginFaultf("插件没有实现钩子 %s", hook)
	}
	return raw, err
}

// runnerError 把 runner 客户端返回的错误映射成分类错误（契约 §8）。
func (o *operation) runnerError(hook string, err error) error {
	var pe *provider.Error
	if errors.As(err, &pe) {
		return err // 装载阶段已经分类过（代码仓库、哈希核对、装载失败）
	}
	cause := redactError(err, o.red.str)
	switch {
	case errors.Is(err, ErrRunnerUnavailable):
		return &provider.Error{Class: provider.ClassRetryable, Code: provider.CodeRunnerUnavailable, Message: "plugin-runner 不可用", Cause: cause}
	case errors.Is(err, ErrRunnerCrashed):
		return &provider.Error{Class: provider.ClassRetryable, Code: provider.CodeRunnerCrashed, Message: fmt.Sprintf("调用钩子 %s 时 plugin-runner 崩溃", hook), Cause: cause, PluginFault: true}
	}
	return retryableErr("", fmt.Sprintf("调用钩子 %s 失败", hook), cause)
}

// isNull 判断钩子返回值是否是 null（钩子返回 undefined / null）。
func isNull(raw json.RawMessage) bool {
	s := strings.TrimSpace(string(raw))
	return s == "" || s == "null"
}
