package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"unicode/utf16"

	"github.com/walkerkiller/coursive-plugins/sdk/provider"
)

type track struct {
	ID       string `json:"id"`
	Language string `json:"language"`
	Revision string `json:"revision"`
	uri      string
}

func (s *source) tracks(ctx context.Context, v video) ([]track, error) {
	var data struct {
		Subtitle struct {
			Subtitles []struct {
				ID       json.Number
				IDString string `json:"id_str"`
				Lan      string
				URL      string `json:"subtitle_url"`
			}
		}
	}
	if err := s.metadata(ctx, "/x/player/v2", v.query(), &data); err != nil {
		return nil, err
	}
	if len(data.Subtitle.Subtitles) > 128 {
		return nil, unavailable("无法读取过多字幕轨道")
	}
	out := []track{}
	for _, item := range data.Subtitle.Subtitles {
		if item.URL == "" {
			continue
		}
		uri := address(item.URL, true)
		id := item.IDString
		if id == "" {
			id = item.ID.String()
		}
		if uri == "" || !positive.MatchString(id) || len(item.Lan) > 64 {
			return nil, invalid("无法确认字幕轨道")
		}
		// Signed URL parameters may rotate independently of the caption file.
		// If the path changes the daemon must discard its previous transcript.
		path, _, _ := strings.Cut(uri, "?")
		rev := fmt.Sprintf("%x", sha256.Sum256([]byte(path)))
		out = append(out, track{id, item.Lan, rev, uri})
	}
	return out, nil
}

type cue struct {
	Start int64  `json:"start_ms"`
	End   int64  `json:"end_ms"`
	Text  string `json:"text"`
}
type transcript struct {
	Revision string `json:"revision"`
	Cues     []cue  `json:"cues"`
}

func (s *source) captions(ctx context.Context, t track) (transcript, error) {
	b, err := s.get(ctx, t.uri)
	if err != nil {
		return transcript{}, err
	}
	var result struct {
		Body []struct {
			From, To *float64
			Content  string
		}
	}
	if json.Unmarshal(b, &result) != nil || len(result.Body) == 0 || len(result.Body) > 10000 {
		return transcript{}, unavailable("无法解析字幕文件")
	}
	out := transcript{Revision: t.Revision}
	var previous int64
	size := 0
	for _, line := range result.Body {
		size += len(line.Content) + 1
		if line.From == nil || line.To == nil || *line.From < 0 || *line.To > 604800 || *line.From >= *line.To || strings.TrimSpace(line.Content) == "" || len(utf16.Encode([]rune(line.Content))) > 8192 || size > 780000 {
			return transcript{}, invalid("无法导入字幕内容或时间轴")
		}
		start, end := int64(math.Round(*line.From*1000)), int64(math.Round(*line.To*1000))
		if start < previous || end <= start {
			return transcript{}, invalid("无法确认字幕顺序或时长")
		}
		out.Cues = append(out.Cues, cue{start, end, line.Content})
		previous = start
	}
	if encoded, _ := json.Marshal(out); len(encoded) > provider.MaxMessage-512 {
		return transcript{}, invalid("无法导入超长字幕")
	}
	return out, nil
}
