package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/walkerkiller/coursive-plugins/sdk/provider"
)

type vault interface {
	VaultGet(context.Context, string) (string, bool, error)
	VaultPut(context.Context, string, string) error
	VaultDelete(context.Context, string) error
}

type source struct {
	vault  vault
	client *http.Client
}

func newSource(v vault) *source {
	return &source{v, &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

func main() {
	if provider.Serve(func(h *provider.Host) provider.Handler { return newSource(h).handle }) != nil {
		os.Exit(1)
	}
}

const sessionKey = "sessdata"

var credential = regexp.MustCompile("^[a-zA-Z0-9%_+=./~-]{1,1000}$")

func (s *source) session(ctx context.Context) (string, error) {
	value, ok, err := s.vault.VaultGet(ctx, sessionKey)
	if err != nil || ok && !credential.MatchString(value) {
		return "", unavailable("无法读取登录状态")
	}
	if !ok {
		return "", nil
	}
	return value, nil
}

type request struct {
	URL    string            `json:"url"`
	Ref    string            `json:"media_ref"`
	Track  string            `json:"track_id"`
	Fields map[string]string `json:"fields"`
}

func (s *source) handle(ctx context.Context, method string, raw json.RawMessage) (any, error) {
	var q request
	if len(raw) > 0 && json.Unmarshal(raw, &q) != nil {
		return nil, invalid("无法读取请求")
	}
	switch method {
	case "initialize":
		init := provider.Init{Protocol: provider.Protocol, Capabilities: []string{"url_import", "subtitles"}}
		// This field is explicitly stored by the provider via the vault. No copy
		// in the host's remembered-form store.
		remember := false
		init.SignIn.Fields = []provider.Field{{Key: sessionKey, Title: "SESSDATA（可选，仅值）", Kind: "password", Remember: &remember}}
		return init, nil
	case "auth.status":
		value, err := s.session(ctx)
		if err != nil {
			return nil, err
		}
		if value == "" {
			return provider.Auth{State: provider.SignedOut}, nil
		}
		return provider.Auth{State: provider.SignedIn}, nil
	case "auth.signIn":
		value := q.Fields[sessionKey]
		if !credential.MatchString(value) {
			return nil, invalid("无法识别凭据，请只输入 SESSDATA 值")
		}
		if err := s.vault.VaultPut(ctx, sessionKey, value); err != nil {
			return nil, unavailable("无法保存登录状态")
		}
		return provider.Auth{State: provider.SignedIn}, nil
	case "auth.signOut":
		if err := s.vault.VaultDelete(ctx, sessionKey); err != nil {
			return nil, unavailable("无法清除登录状态")
		}
		return provider.Auth{State: provider.SignedOut}, nil
	case "courses.list":
		return map[string]any{"courses": []provider.Course{}}, nil
	case "lectures.list":
		return map[string]any{"lectures": []provider.Lecture{}}, nil
	case "url.match":
		_, _, ok := parseLink(q.URL)
		return map[string]bool{"matched": ok}, nil
	case "url.resolve":
		return s.resolve(ctx, q)
	case "subtitles.list", "subtitles.fetch":
		v, ok := parseRef(q.Ref)
		if !ok {
			return nil, invalid("无法识别视频分集")
		}
		tracks, err := s.tracks(ctx, v)
		if err != nil {
			return nil, err
		}
		if method == "subtitles.list" {
			return map[string]any{"tracks": tracks}, nil
		}
		for _, t := range tracks {
			if t.ID == q.Track {
				return s.captions(ctx, t)
			}
		}
		return nil, invalid("无法找到字幕轨道，请重新导入")
	default:
		return nil, provider.ErrMethodNotFound
	}
}

var bvid = regexp.MustCompile("^BV[A-Za-z0-9]{10}$")
var positive = regexp.MustCompile("^[1-9][0-9]{0,17}$")

func parseLink(raw string) (string, int, bool) {
	if bvid.MatchString(raw) {
		return raw, 1, true
	}
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || u.User != nil || u.Scheme != "https" || u.RawPath != "" {
		return "", 0, false
	}
	switch strings.ToLower(u.Host) {
	case "www.bilibili.com", "m.bilibili.com", "bilibili.com":
	default:
		return "", 0, false
	}
	id, ok := strings.CutPrefix(strings.TrimSuffix(u.Path, "/"), "/video/")
	q, err := url.ParseQuery(u.RawQuery)
	if !ok || err != nil || !bvid.MatchString(id) {
		return "", 0, false
	}
	if !q.Has("p") {
		return id, 1, true
	}
	p, err := strconv.Atoi(q.Get("p"))
	return id, p, len(q["p"]) == 1 && positive.MatchString(q.Get("p")) && err == nil
}

type video struct{ bv, cid string }

func (v video) ref() string       { return "bili:" + v.bv + ":" + v.cid }
func (v video) query() url.Values { return url.Values{"bvid": {v.bv}, "cid": {v.cid}} }
func parseRef(raw string) (video, bool) {
	fields := strings.Split(raw, ":")
	if len(fields) != 3 || fields[0] != "bili" || !bvid.MatchString(fields[1]) || !positive.MatchString(fields[2]) {
		return video{}, false
	}
	return video{fields[1], fields[2]}, true
}
