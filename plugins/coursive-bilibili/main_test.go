package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/walkerkiller/coursive-plugins/sdk/provider"
)

type memory struct{ value string }

func (v *memory) VaultGet(context.Context, string) (string, bool, error) {
	return v.value, v.value != "", nil
}
func (v *memory) VaultPut(_ context.Context, _ string, value string) error {
	v.value = value
	return nil
}
func (v *memory) VaultDelete(context.Context, string) error { v.value = ""; return nil }

func mock(f fixture) *source {
	s := newSource(&memory{})
	s.client.Transport = f
	return s
}

func call(t *testing.T, s *source, method, params string) string {
	t.Helper()
	value, err := s.handle(t.Context(), method, []byte(params))
	if err != nil {
		t.Fatal(method, err)
	}
	b, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func checkError(t *testing.T, err error, kind string) *provider.Error {
	t.Helper()
	var e *provider.Error
	if !errors.As(err, &e) || e.Kind != kind || !strings.HasPrefix(e.Message, "无法") {
		t.Fatal(err)
	}
	return e
}

const second = `{"url":"https://www.bilibili.com/video/BV0000000001/?p=2&track=ignored"}`
const ref = `{"media_ref":"bili:BV0000000001:22"}`
const fetch = `{"media_ref":"bili:BV0000000001:22","track_id":"8"}`

func TestMatch(t *testing.T) {
	s := mock(sample)
	for _, raw := range []string{"BV0000000001", "https://m.bilibili.com/video/BV0000000001?p=2", "https://bilibili.com/video/BV0000000001/"} {
		if call(t, s, "url.match", fmt.Sprintf(`{"url":%q}`, raw)) != `{"matched":true}` {
			t.Fatal(raw)
		}
	}
	for _, raw := range []string{"BV000", "http://www.bilibili.com/video/BV0000000001", "https://www.bilibili.com.evil.test/video/BV0000000001", "https://bad@www.bilibili.com/video/BV0000000001", "https://www.bilibili.com/video/BV0000000001?p=0", "https://www.bilibili.com/video/BV0000000001?p=1&p=2"} {
		if _, _, ok := parseLink(raw); ok {
			t.Fatal(raw)
		}
	}
}

func TestCCFirst(t *testing.T) {
	var captions, play int
	s := mock(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/x/player/v2" {
			captions++
			if r.URL.Query().Get("cid") != "22" {
				t.Error("wrong page")
			}
		}
		if r.URL.Path == "/x/player/playurl" {
			play++
			if captions == 0 || r.URL.Query().Get("fnval") != "1" {
				t.Error("unnecessary audio")
			}
		}
		sample(w, r)
	})
	init := call(t, s, "initialize", "{}")
	if !strings.Contains(init, `"capabilities":["url_import","subtitles"]`) || !strings.Contains(init, `"remember":false`) {
		t.Fatal(init)
	}
	m := call(t, s, "url.resolve", second)
	if !strings.Contains(m, "bili:BV0000000001:22") || !strings.Contains(m, "Practice · English") || strings.Contains(m, "audio") || !strings.Contains(m, "movie.mp4") {
		t.Fatal(m)
	}
	tracks := call(t, s, "subtitles.list", ref)
	if strings.Contains(tracks, "hdslb") || strings.Contains(tracks, "ephemeral") || !strings.Contains(tracks, `"language":"en-US"`) {
		t.Fatal(tracks)
	}
	var out transcript
	if json.Unmarshal([]byte(call(t, s, "subtitles.fetch", fetch)), &out) != nil || len(out.Cues) != 1 || out.Cues[0] != (cue{258000, 260000, "Turn the page."}) || out.Revision == "" || !strings.Contains(tracks, out.Revision) {
		t.Fatal(out)
	}
	if call(t, s, "url.resolve", ref) != m || play != 2 {
		t.Fatal("refresh")
	}
	for _, q := range []string{`{"media_ref":"bili:BV0000000001:33"}`, `{"media_ref":"https://evil.test/"}`, `{"url":"https://www.bilibili.com/video/BV0000000001?p=3"}`} {
		_, err := s.handle(t.Context(), "url.resolve", []byte(q))
		checkError(t, err, provider.KindInvalid)
	}
}

func TestAudioOnlyWithoutCC(t *testing.T) {
	s := mock(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/x/player/v2":
			fmt.Fprint(w, `{"code":0,"data":{"subtitle":{"subtitles":[]}}}`)
		case "/x/player/playurl":
			fmt.Fprint(w, `{"code":0,"data":{"dash":{"audio":[{"baseUrl":"https://v.bilivideo.cn/high","bandwidth":192000},{"base_url":"https://v.bilivideo.cn/low","bandwidth":64000}]},"durl":[{"url":"https://v.bilivideo.cn/1"},{"url":"https://v.bilivideo.cn/2"}]}}`)
		case "/x/web-interface/view":
			sample(w, r)
		default:
			t.Fatal("attempted body download")
		}
	})
	for _, q := range []string{second, ref} {
		m := call(t, s, "url.resolve", q)
		if !strings.Contains(m, `"audio":{"url":"https://v.bilivideo.cn/low"`) || strings.Contains(m, `"video"`) {
			t.Fatal(m)
		}
	}
	if call(t, s, "subtitles.list", ref) != `{"tracks":[]}` {
		t.Fatal("missing fallback")
	}
}

func TestVaultIsolation(t *testing.T) {
	s := mock(func(w http.ResponseWriter, r *http.Request) {
		_, err := r.Cookie("SESSDATA")
		if (r.URL.Host == "api.bilibili.com") != (err == nil) {
			t.Fatal("wrong credential scope")
		}
		sample(w, r)
	})
	if !strings.Contains(call(t, s, "auth.status", "{}"), "signed_out") {
		t.Fatal("initial")
	}
	_, err := s.handle(t.Context(), "auth.signIn", []byte(`{"fields":{"sessdata":"a;b"}}`))
	checkError(t, err, provider.KindInvalid)
	synthetic := strings.Repeat("x", 17)
	for _, out := range []string{call(t, s, "auth.signIn", fmt.Sprintf(`{"fields":{"sessdata":%q}}`, synthetic)), call(t, s, "auth.status", "{}"), call(t, s, "url.resolve", second), call(t, s, "subtitles.fetch", fetch)} {
		if strings.Contains(out, synthetic) {
			t.Fatal("exposed secret")
		}
	}
	call(t, s, "auth.signOut", "{}")
	if !strings.Contains(call(t, s, "auth.status", "{}"), "signed_out") {
		t.Fatal("logout")
	}
}

func TestLimitAndErrors(t *testing.T) {
	for _, tc := range []struct {
		status, code int
		kind         string
	}{{429, 0, "rate_limited"}, {412, 0, "rate_limited"}, {200, -352, "rate_limited"}, {200, -101, "auth_required"}, {403, 0, "unavailable"}, {500, 0, "unavailable"}, {302, 0, "unavailable"}} {
		count := 0
		s := mock(func(w http.ResponseWriter, r *http.Request) {
			count++
			w.Header().Set("Retry-After", "91")
			w.Header().Set("Location", "https://unrelated.test/")
			w.WriteHeader(tc.status)
			fmt.Fprintf(w, `{"code":%d,"message":"private"}`, tc.code)
		})
		_, err := s.handle(t.Context(), "url.resolve", []byte(second))
		e := checkError(t, err, tc.kind)
		if count != 1 || strings.Contains(e.Message, "private") || tc.status == 429 && e.RetryAfterSec != 91 {
			t.Fatal(tc, count)
		}
	}
}

func TestInvalidCaption(t *testing.T) {
	for _, body := range []string{`[]`, `[{"from":3,"to":2,"content":"x"}]`, `[{"to":1,"content":"x"}]`, `[{"from":2,"to":3,"content":"x"},{"from":1,"to":2,"content":"y"}]`, `[{"from":1,"to":2,"content":" "}]`, strings.Repeat(" ", 2<<20)} {
		s := mock(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/en" {
				fmt.Fprint(w, `{"body":`+body+"}")
				return
			}
			sample(w, r)
		})
		if _, err := s.handle(t.Context(), "subtitles.fetch", []byte(fetch)); err == nil {
			t.Fatal("invalid timeline")
		}
	}
	for _, uri := range []string{"https://i.hdslb.com.evil.test/x", "http://i.hdslb.com/x", "//x@i.hdslb.com/x", "https://i.hdslb.com:8443/x", "https://127.0.0.1/x"} {
		if address(uri, true) != "" || address(uri, false) != "" {
			t.Fatal(uri)
		}
	}
}

type offline struct{}

func (offline) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("private transport detail")
}

func TestNetworkFailureAndOptionalPlayback(t *testing.T) {
	s := newSource(&memory{})
	s.client.Transport = offline{}
	_, err := s.handle(t.Context(), "url.resolve", []byte(second))
	if strings.Contains(checkError(t, err, provider.KindUnavailable).Message, "private") {
		t.Fatal("leaked transport error")
	}
	for _, status := range []int{403, 429} {
		s = mock(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/x/player/playurl" {
				w.WriteHeader(status)
				return
			}
			sample(w, r)
		})
		result, err := s.handle(t.Context(), "url.resolve", []byte(second))
		if status == 429 {
			checkError(t, err, provider.KindRateLimited)
			continue
		}
		if err != nil || result.(resolved).Video != nil {
			t.Fatal("discarded accessible captions")
		}
		if !strings.Contains(call(t, s, "subtitles.fetch", fetch), "Turn the page.") {
			t.Fatal("no captions")
		}
	}
}
