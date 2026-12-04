package arkasset

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"video-canvas/internal/provider"
)

var diagnosticField = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

func safeField(value any) string {
	text, _ := value.(string)
	if diagnosticField.MatchString(text) {
		return text
	}
	return ""
}

func requestID(body map[string]any) string {
	metadata, _ := body["ResponseMetadata"].(map[string]any)
	return safeField(metadata["RequestId"])
}

func filingResponseError(action string, response *http.Response, body map[string]any, code string) *provider.FilingError {
	status := response.StatusCode
	if code == "" {
		code = "UnexpectedResponse"
	}
	retry := status == http.StatusTooManyRequests && code != "UnexpectedResponse" && code != "UnknownUpstreamError"
	return &provider.FilingError{
		Action: action, Code: code, HTTP: status, RequestID: requestID(body), Retry: retry,
		Uncertain: !retry && (status >= 500 || status < 400 && (code == "UnexpectedResponse" || code == "UnknownUpstreamError") || status == http.StatusRequestTimeout),
		Delay:     retryDelay(response.Header.Get("Retry-After")),
	}
}

func retryDelay(value string) time.Duration {
	if seconds, err := strconv.ParseInt(value, 10, 32); err == nil && seconds >= 0 {
		return time.Duration(seconds) * time.Second
	}
	if date, err := http.ParseTime(value); err == nil {
		return max(0, time.Until(date))
	}
	return 0
}

// ListAssetGroups 按项目和素材组类型查询一页方舟素材组。
func (c *Client) ListAssetGroups(ctx context.Context, target provider.FilingTarget, groupType, nextToken string) (provider.FilingGroupPage, error) {
	const action = "ListAssetGroups"
	project := projectName(target)
	query := map[string]any{
		"ProjectName": project, "Filter": map[string]string{"GroupType": groupType}, "MaxResults": 30,
	}
	if nextToken != "" {
		query["NextToken"] = nextToken
	}
	body, err := c.call(ctx, target, action, query)
	if err != nil {
		return provider.FilingGroupPage{}, err
	}
	result, ok := body["Result"].(map[string]any)
	if !ok {
		return provider.FilingGroupPage{}, &provider.FilingError{Action: action, Code: "UnexpectedResponse", RequestID: requestID(body)}
	}
	page := provider.FilingGroupPage{Items: []provider.FilingGroup{}, NextToken: stringField(result, "NextToken"), RequestID: requestID(body)}
	items, _ := result["Items"].([]any)
	for _, entry := range items {
		item, _ := entry.(map[string]any)
		group := parseFilingGroup(item)
		if group.ID != "" && group.Type == groupType && group.Project == project {
			page.Items = append(page.Items, group)
		}
	}
	return page, nil
}

func parseFilingGroup(body map[string]any) provider.FilingGroup {
	return provider.FilingGroup{
		ID: stringField(body, "Id"), Name: stringField(body, "Name"), Type: stringField(body, "GroupType"),
		Project: stringField(body, "ProjectName"), RequestID: requestID(body),
	}
}

// GetAssetGroup 查询目标组并核对所属项目。
func (c *Client) GetAssetGroup(ctx context.Context, target provider.FilingTarget) (provider.FilingGroup, error) {
	body, err := c.call(ctx, target, "GetAssetGroup", map[string]any{"Id": target.GroupID, "ProjectName": projectName(target)})
	if err != nil {
		return provider.FilingGroup{}, err
	}
	group := parseFilingGroup(body)
	if group.ID != target.GroupID || group.Project != projectName(target) || group.Type == "" {
		return group, &provider.FilingError{Action: "GetAssetGroup", Code: "GroupMismatch", RequestID: group.RequestID}
	}
	return group, nil
}

// FindAsset 分页核对提交名，只返回唯一匹配的素材。
func (c *Client) FindAsset(ctx context.Context, target provider.FilingTarget, groupType, name string) (string, error) {
	query := map[string]any{
		"Filter":      map[string]any{"GroupType": groupType, "GroupIds": []string{target.GroupID}, "Name": name},
		"ProjectName": projectName(target), "MaxResults": 50,
	}
	var found string
	for range 20 {
		body, err := c.call(ctx, target, "ListAssets", query)
		if err != nil {
			return "", err
		}
		result, _ := body["Result"].(map[string]any)
		items, _ := result["Items"].([]any)
		for _, entry := range items {
			item, _ := entry.(map[string]any)
			if !matchesAsset(item, target, name) {
				continue
			}
			if id := stringField(item, "Id"); id != "" {
				if found != "" && found != id {
					return "", &provider.FilingError{Action: "ListAssets", Code: "MultipleMatches", RequestID: requestID(body)}
				}
				found = id
			}
		}
		next := stringField(result, "NextToken")
		if next == "" {
			return found, nil
		}
		query["NextToken"] = next
	}
	return "", &provider.FilingError{Action: "ListAssets", Code: "PaginationLimit"}
}

func matchesAsset(item map[string]any, target provider.FilingTarget, name string) bool {
	return item["Name"] == name && item["GroupId"] == target.GroupID &&
		item["ProjectName"] == projectName(target) && item["AssetType"] == "Image"
}
