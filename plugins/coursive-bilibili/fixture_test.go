package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
)

// In-memory HTTP fixture also injected into the integration binary by a
// build overlay. No test hooks, URLs or credentials in the shipped binary.
type fixture func(http.ResponseWriter, *http.Request)

func (f fixture) RoundTrip(req *http.Request) (*http.Response, error) {
	w := httptest.NewRecorder()
	f(w, req)
	return w.Result(), nil
}

func sample(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/x/web-interface/view":
		fmt.Fprint(w, `{"code":0,"data":{"bvid":"BV0000000001","title":"Practice","pages":[{"page":1,"cid":11},{"page":2,"cid":22,"part":"English"}]}}`)
	case "/x/player/v2":
		fmt.Fprint(w, `{"code":0,"data":{"subtitle":{"subtitles":[{"id":7,"lan":"zh","subtitle_url":"//i0.hdslb.com/zh"},{"id_str":"8","lan":"en-US","subtitle_url":"//i0.hdslb.com/en?temp=ephemeral"}]}}}`)
	case "/x/player/playurl":
		fmt.Fprint(w, `{"code":0,"data":{"durl":[{"url":"https://v.bilivideo.com/movie.mp4"}]}}`)
	case "/en":
		fmt.Fprint(w, `{"body":[{"from":258.0001,"to":259.9999,"content":"Turn the page."}]}`)
	default:
		w.WriteHeader(404)
	}
}
