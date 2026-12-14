package main

import (
	"context"
	"net/url"
	"strconv"
	"strings"

	"github.com/walkerkiller/coursive-plugins/sdk/provider"
)

type resolved struct {
	Ref   string            `json:"media_ref"`
	Title string            `json:"title"`
	Audio *provider.Address `json:"audio,omitempty"`
	Video *provider.Address `json:"video,omitempty"`
}

func (s *source) identify(ctx context.Context, q request) (video, string, error) {
	var v video
	page := 0
	var ok bool
	if q.Ref != "" {
		v, ok = parseRef(q.Ref)
		if !ok || q.URL != "" {
			return v, "", invalid("无法识别媒体标识")
		}
	} else {
		v.bv, page, ok = parseLink(q.URL)
		if !ok {
			return v, "", invalid("无法识别链接或 BV 号")
		}
	}
	var data struct {
		Title, Bvid string
		Pages       []struct {
			Page int
			CID  int64
			Part string
		}
	}
	if err := s.metadata(ctx, "/x/web-interface/view", url.Values{"bvid": {v.bv}}, &data); err != nil {
		return v, "", err
	}
	if data.Bvid != v.bv || strings.TrimSpace(data.Title) == "" {
		return v, "", unavailable("无法确认视频信息")
	}
	// A saved selection follows the original cid even after a page reorder.
	for _, p := range data.Pages {
		cid := strconv.FormatInt(p.CID, 10)
		if p.CID <= 0 || (q.Ref == "" && p.Page != page) || (q.Ref != "" && v.cid != cid) {
			continue
		}
		v.cid = cid
		if len(data.Pages) > 1 && p.Part != "" {
			data.Title += " · " + p.Part
		}
		if len(data.Title) > 960 {
			return v, "", unavailable("无法导入超长标题")
		}
		return v, data.Title, nil
	}
	return v, "", invalid("无法找到指定分集")
}

type playback struct {
	DURL []struct{ URL string }
	Dash struct {
		Audio []struct {
			Base      string `json:"baseUrl"`
			Alternate string `json:"base_url"`
			Bandwidth int
		}
	}
}

func (s *source) stream(ctx context.Context, v video, audio bool) (*provider.Address, error) {
	q := v.query()
	q.Set("fnval", "1")
	if audio {
		q.Set("fnval", "16")
	}
	var data playback
	if err := s.metadata(ctx, "/x/player/playurl", q, &data); err != nil {
		return nil, err
	}
	var raw string
	if audio {
		// Prefer the lightest usable audio representation for local transcription.
		best := 0
		for _, a := range data.Dash.Audio {
			src := address(a.Base, false)
			if src == "" {
				src = address(a.Alternate, false)
			}
			if src != "" && (raw == "" || a.Bandwidth > 0 && (best == 0 || a.Bandwidth < best)) {
				raw, best = src, a.Bandwidth
			}
		}
	} else if len(data.DURL) == 1 {
		// A DASH video track has no sound. Never present it or a partial segment
		// as a complete video.
		raw = address(data.DURL[0].URL, false)
	}
	if raw == "" {
		return nil, nil
	}
	return &provider.Address{URL: raw, Headers: map[string]string{"Referer": "https://www.bilibili.com/video/" + v.bv + "/"}}, nil
}

func (s *source) resolve(ctx context.Context, q request) (resolved, error) {
	v, title, err := s.identify(ctx, q)
	if err != nil {
		return resolved{}, err
	}
	result := resolved{Ref: v.ref(), Title: title}
	if q.Ref == "" {
		tracks, err := s.tracks(ctx, v)
		if err != nil {
			return resolved{}, err
		}
		if len(tracks) == 0 {
			result.Audio, err = s.stream(ctx, v, true)
			if err != nil {
				return resolved{}, err
			}
		}
	}
	// Only resolve addresses. The daemon owns all playback and explicit caching.
	result.Video, err = s.stream(ctx, v, false)
	if err != nil {
		// Optional playback metadata must not discard an accessible transcript
		// or audio address. Never retry or switch endpoints on throttling.
		if e, ok := err.(*provider.Error); q.Ref != "" || !ok || e.Kind == provider.KindRateLimited {
			return resolved{}, err
		}
		return result, nil
	}
	if q.Ref != "" && result.Video == nil {
		result.Audio, err = s.stream(ctx, v, true)
	}
	return result, err
}
