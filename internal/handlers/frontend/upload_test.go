package frontendHandlers

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"opencsg.com/portal/pkg/s3"
)

func newTestS3Client(t *testing.T, serverURL, bucket string) *s3.Client {
	t.Helper()
	endpoint := strings.TrimPrefix(serverURL, "http://")
	mc, err := minio.New(endpoint, &minio.Options{
		Creds:        credentials.NewStaticV4("test-access", "test-secret", ""),
		Secure:       false,
		BucketLookup: minio.BucketLookupPath,
		Region:       "us-east-1",
	})
	if err != nil {
		t.Fatalf("failed to create test minio client: %v", err)
	}
	return &s3.Client{
		Client: *mc,
		Bucket: bucket,
	}
}

func newStubS3Server(t *testing.T, putCalls *int) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Query().Has("uploads"):
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Bucket>b</Bucket><Key>k</Key><UploadId>u1</UploadId></InitiateMultipartUploadResult>`))
		case r.Method == http.MethodPut:
			if putCalls != nil {
				*putCalls++
			}
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("ETag", `"d41d8cd98f00b204e9800998ecf8427e"`)
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && r.URL.Query().Has("uploadId"):
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Location>http://s3.local/obj</Location><Bucket>b</Bucket><Key>k</Key><ETag>"d41d8cd98f00b204e9800998ecf8427e"</ETag></CompleteMultipartUploadResult>`))
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
}

func makeMultipartRequest(t *testing.T, target, fieldName, filename string, payload []byte, extraFields map[string]string) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile(fieldName, filename)
	if err != nil {
		t.Fatalf("CreateFormFile failed: %v", err)
	}
	if _, err := part.Write(payload); err != nil {
		t.Fatalf("part.Write failed: %v", err)
	}
	for k, v := range extraFields {
		if err := writer.WriteField(k, v); err != nil {
			t.Fatalf("WriteField failed: %v", err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("writer.Close failed: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, target, &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return req
}

func makeTinyPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 1, 1))
	img.Set(0, 0, color.RGBA{R: 255, G: 0, B: 0, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode failed: %v", err)
	}
	return buf.Bytes()
}

func TestUploadCreateAcceptsFallbackUploadField(t *testing.T) {
	gin.SetMode(gin.TestMode)
	putCalls := 0
	srv := newStubS3Server(t, &putCalls)
	defer srv.Close()

	h := &UploadHandlerImpl{
		S3:        newTestS3Client(t, srv.URL, "public-bucket"),
		PrivateS3: newTestS3Client(t, srv.URL, "private-bucket"),
	}
	router := gin.New()
	router.POST("/internal_api/upload", h.Create)

	// Clients such as rich-text editors send the file under form field "upload".
	req := makeMultipartRequest(t, "/internal_api/upload", "upload", "note.txt", []byte("hello csghub"), map[string]string{
		"namespace": "comment",
	})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("Create with 'upload' field returned status %d, want %d; body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	if putCalls != 1 {
		t.Fatalf("expected 1 S3 PUT call, got %d", putCalls)
	}
	var resp map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("invalid JSON response: %v", err)
	}
	if !strings.HasPrefix(resp["code"], "comment/") {
		t.Fatalf("unexpected object key code %q", resp["code"])
	}
}

func TestUploadCreateStillAcceptsFileFieldAndRejectsMissing(t *testing.T) {
	gin.SetMode(gin.TestMode)
	putCalls := 0
	srv := newStubS3Server(t, &putCalls)
	defer srv.Close()

	h := &UploadHandlerImpl{
		S3:        newTestS3Client(t, srv.URL, "public-bucket"),
		PrivateS3: newTestS3Client(t, srv.URL, "private-bucket"),
	}
	router := gin.New()
	router.POST("/internal_api/upload", h.Create)

	req := makeMultipartRequest(t, "/internal_api/upload", "file", "a.txt", []byte("ok"), nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || putCalls != 1 {
		t.Fatalf("Create with 'file' field failed: status=%d calls=%d body=%s", rec.Code, putCalls, rec.Body.String())
	}

	emptyReq := makeMultipartRequest(t, "/internal_api/upload", "other", "a.txt", []byte("ok"), nil)
	emptyRec := httptest.NewRecorder()
	router.ServeHTTP(emptyRec, emptyReq)
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("Create with unknown field returned %d, want 400", emptyRec.Code)
	}
}

func TestUploadPrivateCreateCheckImageRejectsEmptyAndAcceptsTinyPNG(t *testing.T) {
	gin.SetMode(gin.TestMode)
	putCalls := 0
	srv := newStubS3Server(t, &putCalls)
	defer srv.Close()

	h := &UploadHandlerImpl{
		S3:        newTestS3Client(t, srv.URL, "public-bucket"),
		PrivateS3: newTestS3Client(t, srv.URL, "private-bucket"),
	}
	router := gin.New()
	router.POST("/internal_api/private_upload", h.PrivateCreate)

	tinyPNG := makeTinyPNG(t)
	if len(tinyPNG) >= 512 {
		t.Fatalf("expected tiny PNG < 512 bytes, got %d", len(tinyPNG))
	}
	req := makeMultipartRequest(t, "/internal_api/private_upload?check_image=true", "upload", "pixel.png", tinyPNG, nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || putCalls != 1 {
		t.Fatalf("PrivateCreate valid tiny PNG failed: status=%d calls=%d body=%s", rec.Code, putCalls, rec.Body.String())
	}

	txtReq := makeMultipartRequest(t, "/internal_api/private_upload?check_image=true", "file", "fake.png", []byte("not an image"), nil)
	txtRec := httptest.NewRecorder()
	router.ServeHTTP(txtRec, txtReq)
	if txtRec.Code != http.StatusBadRequest {
		t.Fatalf("PrivateCreate non-image with check_image=true returned %d, want 400", txtRec.Code)
	}
}

func TestGetUrlByObjectKeyReturnsRequestedObjectKey(t *testing.T) {
	gin.SetMode(gin.TestMode)
	srv := newStubS3Server(t, nil)
	defer srv.Close()

	h := &UploadHandlerImpl{
		S3:        newTestS3Client(t, srv.URL, "public-bucket"),
		PrivateS3: newTestS3Client(t, srv.URL, "private-bucket"),
	}
	router := gin.New()
	router.GET("/internal_api/oss_temp_url", h.GetUrlByObjectKey)

	const wantKey = "comment/test-object-123"
	req := httptest.NewRequest(http.MethodGet, "/internal_api/oss_temp_url?object_key="+wantKey, nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GetUrlByObjectKey returned status %d, want %d; body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var resp map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("invalid JSON response: %v", err)
	}
	if resp["code"] != wantKey {
		t.Fatalf("GetUrlByObjectKey returned code=%q, want %q", resp["code"], wantKey)
	}
	if !strings.Contains(resp["url"], wantKey) {
		t.Fatalf("expected presigned url to reference %q, got %q", wantKey, resp["url"])
	}
}
