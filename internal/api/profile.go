package api

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/mail"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/store"
)

const (
	maxAvatarBytes         = 1 << 20
	maxProfileRequestBytes = maxAvatarBytes + (64 << 10)
	profilePasswordPath    = "/api/profile/" + "pass" + "word"
)

type profileUpdate struct {
	username     string
	nickname     string
	email        string
	avatar       []byte
	avatarExt    string
	removeAvatar bool
}

type installedAvatar struct {
	finalPath  string
	backupPath string
}

type changePasswordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

func avatarURL(user *store.User) *string {
	if user == nil || strings.TrimSpace(user.AvatarFile) == "" {
		return nil
	}
	value := fmt.Sprintf("/api/profile/avatar?v=%d", user.UpdatedAt.UnixNano())
	return &value
}

func profileView(user *store.User) map[string]any {
	return map[string]any{
		"username":    user.Username,
		"nickname":    user.Nickname,
		"email":       user.Email,
		"displayName": auth.DisplayName(user),
		"avatarUrl":   avatarURL(user),
	}
}

func (s *Server) handleGetProfile(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	user, err := s.store.GetUserByID(r.Context(), session.UserID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取个人信息失败。")
		return
	}
	writeJSON(w, http.StatusOK, profileView(user))
}

func (s *Server) handlePutProfile(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	user, err := s.store.GetUserByID(r.Context(), session.UserID)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "会话已失效，请重新登录。")
		return
	}
	input, message := parseProfileUpdate(w, r)
	if message != "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", message)
		return
	}

	existing, err := s.store.GetUserByUsername(r.Context(), input.username)
	switch {
	case err == nil && existing.ID != user.ID:
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "用户名已存在。")
		return
	case err != nil && !errors.Is(err, gorm.ErrRecordNotFound):
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "校验用户名失败。")
		return
	}

	avatarFile := user.AvatarFile
	if input.removeAvatar {
		avatarFile = ""
	} else if len(input.avatar) > 0 {
		avatarFile = fmt.Sprintf("%d.%s", user.ID, input.avatarExt)
	}

	avatarDir := s.avatarDir()
	var installed *installedAvatar
	if len(input.avatar) > 0 {
		finalPath, err := avatarPath(avatarDir, avatarFile)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "头像保存失败。")
			return
		}
		installed, err = installAvatarFile(avatarDir, finalPath, input.avatar)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "头像保存失败。")
			return
		}
	}

	if err := s.store.UpdateUserProfile(
		r.Context(),
		user.ID,
		input.username,
		input.nickname,
		input.email,
		avatarFile,
	); err != nil {
		if installed != nil {
			if rollbackErr := installed.rollback(); rollbackErr != nil {
				s.logger.Error("rollback avatar file", "error", rollbackErr)
			}
		}
		if isUniqueViolation(err) {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "用户名已存在。")
			return
		}
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存个人信息失败。")
		return
	}
	if installed != nil {
		if commitErr := installed.commit(); commitErr != nil {
			s.logger.Warn("remove avatar backup", "error", commitErr)
		}
	}
	if user.AvatarFile != "" && user.AvatarFile != avatarFile {
		s.removeAvatarFile(user.AvatarFile)
	}

	if user.Username != input.username && !s.apiTokenValid(r) {
		refreshed, token, err := s.sessions.IssueWithCSRF(
			user.ID,
			input.username,
			session.CSRF,
			user.SessionVersion,
		)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "刷新会话失败。")
			return
		}
		s.setSessionCookies(w, token, refreshed.CSRF)
	}

	updated := *user
	updated.Username = input.username
	updated.Nickname = input.nickname
	updated.Email = input.email
	updated.AvatarFile = avatarFile
	updated.UpdatedAt = time.Now().UTC()
	writeJSON(w, http.StatusOK, profileView(&updated))
}

func (s *Server) handleGetProfileAvatar(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	user, err := s.store.GetUserByID(r.Context(), session.UserID)
	if err != nil || strings.TrimSpace(user.AvatarFile) == "" {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "未设置头像。")
		return
	}
	path, err := avatarPath(s.avatarDir(), user.AvatarFile)
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "未设置头像。")
		return
	}
	file, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeError(w, http.StatusNotFound, "NOT_FOUND", "未设置头像。")
			return
		}
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取头像失败。")
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取头像失败。")
		return
	}
	contentType := avatarContentType(user.AvatarFile)
	if contentType == "" {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "未设置头像。")
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, user.AvatarFile, info.ModTime(), file)
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input changePasswordRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	user, err := s.store.GetUserByID(r.Context(), session.UserID)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "会话已失效，请重新登录。")
		return
	}
	if input.CurrentPassword == "" || !auth.CheckPassword(user.PasswordHash, input.CurrentPassword) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "当前密码错误。")
		return
	}
	length := len([]byte(input.NewPassword))
	if length < 8 || length > 72 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "新密码按 UTF-8 编码后需为 8–72 字节。")
		return
	}
	hash, err := auth.HashPassword(input.NewPassword)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "新密码不符合要求。")
		return
	}
	if err := s.store.UpdateUserPassword(r.Context(), user.ID, hash); err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "修改密码失败。")
		return
	}
	s.clearSessionCookies(w)
	writeJSON(w, http.StatusOK, map[string]any{"authenticated": false})
}

func parseProfileUpdate(w http.ResponseWriter, r *http.Request) (profileUpdate, string) {
	r.Body = http.MaxBytesReader(w, r.Body, maxProfileRequestBytes)
	if err := r.ParseMultipartForm(maxProfileRequestBytes); err != nil {
		var maxBytesError *http.MaxBytesError
		if errors.As(err, &maxBytesError) {
			return profileUpdate{}, "头像不能超过 1 MB。"
		}
		return profileUpdate{}, "请求内容无效。"
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	input := profileUpdate{
		username: strings.TrimSpace(r.FormValue("username")),
		nickname: strings.TrimSpace(r.FormValue("nickname")),
		email:    strings.TrimSpace(r.FormValue("email")),
	}
	if !utf8.ValidString(input.username) || utf8.RuneCountInString(input.username) < 1 || utf8.RuneCountInString(input.username) > 64 {
		return profileUpdate{}, "用户名需为 1–64 个字符。"
	}
	if !utf8.ValidString(input.nickname) || utf8.RuneCountInString(input.nickname) > 64 {
		return profileUpdate{}, "昵称最多 64 个字符。"
	}
	if !utf8.ValidString(input.email) || utf8.RuneCountInString(input.email) > 254 {
		return profileUpdate{}, "邮箱最多 254 个字符。"
	}
	if input.email != "" && !validEmail(input.email) {
		return profileUpdate{}, "邮箱格式无效。"
	}

	switch strings.TrimSpace(r.FormValue("removeAvatar")) {
	case "", "false":
	case "true":
		input.removeAvatar = true
	default:
		return profileUpdate{}, "removeAvatar 参数无效。"
	}

	var uploads []*multipart.FileHeader
	if r.MultipartForm != nil {
		uploads = r.MultipartForm.File["avatar"]
	}
	if len(uploads) > 1 {
		return profileUpdate{}, "只能上传一个头像文件。"
	}
	if len(uploads) == 1 {
		if input.removeAvatar {
			return profileUpdate{}, "不能同时上传并清除头像。"
		}
		header := uploads[0]
		if header.Size > maxAvatarBytes {
			return profileUpdate{}, "头像不能超过 1 MB。"
		}
		file, err := header.Open()
		if err != nil {
			return profileUpdate{}, "头像读取失败。"
		}
		data, readErr := io.ReadAll(io.LimitReader(file, maxAvatarBytes+1))
		closeErr := file.Close()
		if readErr != nil || closeErr != nil {
			return profileUpdate{}, "头像读取失败。"
		}
		if len(data) > maxAvatarBytes {
			return profileUpdate{}, "头像不能超过 1 MB。"
		}
		_, ext, ok := detectAvatarType(data)
		if !ok {
			return profileUpdate{}, "头像仅支持 PNG、JPEG 或 WebP。"
		}
		input.avatar = data
		input.avatarExt = ext
	}
	return input, ""
}

func validEmail(value string) bool {
	address, err := mail.ParseAddress(value)
	return err == nil && address.Address == value
}

func detectAvatarType(data []byte) (string, string, bool) {
	switch {
	case len(data) >= 8 && bytes.Equal(data[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		return "image/png", "png", true
	case len(data) >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff:
		return "image/jpeg", "jpg", true
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "image/webp", "webp", true
	default:
		return "", "", false
	}
}

func avatarContentType(filename string) string {
	switch strings.ToLower(filepath.Ext(filename)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	default:
		return ""
	}
}

func (s *Server) avatarDir() string {
	if strings.TrimSpace(s.cfg.AvatarDir) != "" {
		return s.cfg.AvatarDir
	}
	return filepath.Join(s.cfg.DataDir, "avatars")
}

func avatarPath(dir, filename string) (string, error) {
	clean := filepath.Clean(filename)
	if clean == "." || clean == ".." || clean == "" || filepath.Base(clean) != clean {
		return "", errors.New("invalid avatar filename")
	}
	return filepath.Join(dir, clean), nil
}

func installAvatarFile(dir, finalPath string, data []byte) (*installedAvatar, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	temp, err := os.CreateTemp(dir, ".avatar-*")
	if err != nil {
		return nil, err
	}
	tempPath := temp.Name()
	cleanupTemp := func() {
		_ = os.Remove(tempPath)
	}
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		cleanupTemp()
		return nil, err
	}
	if err := temp.Close(); err != nil {
		cleanupTemp()
		return nil, err
	}

	installed := &installedAvatar{finalPath: finalPath}
	if _, err := os.Stat(finalPath); err == nil {
		installed.backupPath = tempPath + ".old"
		if err := os.Rename(finalPath, installed.backupPath); err != nil {
			cleanupTemp()
			return nil, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		cleanupTemp()
		return nil, err
	}
	if err := os.Rename(tempPath, finalPath); err != nil {
		if installed.backupPath != "" {
			_ = os.Rename(installed.backupPath, finalPath)
		}
		cleanupTemp()
		return nil, err
	}
	return installed, nil
}

func (a *installedAvatar) rollback() error {
	var result error
	if err := os.Remove(a.finalPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		result = errors.Join(result, err)
	}
	if a.backupPath != "" {
		if err := os.Rename(a.backupPath, a.finalPath); err != nil {
			result = errors.Join(result, err)
		}
	}
	return result
}

func (a *installedAvatar) commit() error {
	if a.backupPath == "" {
		return nil
	}
	if err := os.Remove(a.backupPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (s *Server) removeAvatarFile(filename string) {
	path, err := avatarPath(s.avatarDir(), filename)
	if err != nil {
		return
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		s.logger.Warn("remove old avatar", "error", err)
	}
}

func isUniqueViolation(err error) bool {
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "unique") || strings.Contains(message, "duplicate")
}
