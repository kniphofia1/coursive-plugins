package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/walkerkiller/coursive-plugins/sdk/provider"
)

func unavailable(msg string) error { return provider.Errorf(provider.KindUnavailable, "%s", msg) }
func invalid(msg string) error     { return provider.Errorf(provider.KindInvalid, "%s", msg) }

func failure(code int, retry string) error {
	switch code {
	case 412, 429, 509, -412, -352, -509, -799:
		sec, err := strconv.Atoi(retry)
		if when, e := http.ParseTime(retry); err != nil && e == nil {
			sec = int(time.Until(when).Seconds()) + 1
		}
		if sec < 1 {
			sec = 60
		}
		return &provider.Error{Kind: provider.KindRateLimited, Message: "无法继续请求，访问受限，请稍后再试", RetryAfterSec: min(sec, 86400)}
	case 401, -101, -111:
		return provider.Errorf(provider.KindAuthRequired, "无法验证登录状态，请重新配置凭据")
	default:
		return unavailable("无法访问该资源，请检查权限和网络")
	}
}

// External addresses are never accepted from RPC callers. Restrict even
// platform-provided URLs to HTTPS and the role-specific hosts in the manifest.
func address(raw string, subtitle bool) string {
	if strings.HasPrefix(raw, "//") {
		raw = "https:" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 8192 || u.Scheme != "https" || u.User != nil || u.Port() != "" || u.Fragment != "" {
		return ""
	}
	host := strings.ToLower(u.Host)
	if subtitle {
		if host == "subtitle.bilibili.com" || strings.HasSuffix(host, ".hdslb.com") {
			return raw
		}
	} else if strings.HasSuffix(host, ".bilivideo.com") || strings.HasSuffix(host, ".bilivideo.cn") {
		return raw
	}
	return ""
}

const api = "https://api.bilibili.com"

func (s *source) get(ctx context.Context, raw string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, invalid("无法识别资源地址")
	}
	if req.URL.Host == "api.bilibili.com" && req.URL.Scheme == "https" {
		session, err := s.session(ctx)
		if err != nil {
			return nil, err
		}
		if session != "" {
			req.AddCookie(&http.Cookie{Name: "SESSDATA", Value: session})
		}
	} else if address(raw, true) == "" {
		return nil, invalid("无法确认字幕来源")
	}
	res, err := s.client.Do(req)
	if err != nil {
		return nil, unavailable("无法连接来源，请检查网络")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, failure(res.StatusCode, res.Header.Get("Retry-After"))
	}
	const limit = 2 << 20
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(b) > limit {
		return nil, unavailable("无法读取来源响应或内容过大")
	}
	return b, nil
}

func (s *source) metadata(ctx context.Context, path string, q url.Values, out any) error {
	b, err := s.get(ctx, api+path+"?"+q.Encode())
	if err != nil {
		return err
	}
	var envelope struct {
		Code *int
		Data json.RawMessage
	}
	if json.Unmarshal(b, &envelope) != nil || envelope.Code == nil {
		return unavailable("无法读取来源响应")
	}
	if *envelope.Code != 0 {
		return failure(*envelope.Code, "")
	}
	if len(envelope.Data) == 0 || envelope.Data[0] != '{' || json.Unmarshal(envelope.Data, out) != nil {
		return unavailable("无法解析来源数据")
	}
	return nil
}
