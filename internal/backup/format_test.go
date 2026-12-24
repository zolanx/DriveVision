package backup

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"io"
	"testing"
)

const testBackupPassword = "correct horse battery"

func encryptTestPayload(t *testing.T, payload []byte) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer, err := newEncryptWriter(&buffer, testBackupPassword)
	if err != nil {
		t.Fatalf("new encrypt writer: %v", err)
	}
	if _, err := writer.Write(payload); err != nil {
		t.Fatalf("write payload: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close encrypt writer: %v", err)
	}
	return buffer.Bytes()
}

func decryptTestPayload(t *testing.T, data []byte, password string) ([]byte, error) {
	t.Helper()
	reader, err := newDecryptReader(bytes.NewReader(data), password)
	if err != nil {
		return nil, err
	}
	return io.ReadAll(reader)
}

func TestBackupFormatRoundTripAcrossChunkBoundaries(t *testing.T) {
	sizes := []int{0, 1, chunkSize - 1, chunkSize, chunkSize + 1, chunkSize*2 + 17}
	for _, size := range sizes {
		payload := make([]byte, size)
		if _, err := rand.Read(payload); err != nil {
			t.Fatalf("random payload: %v", err)
		}
		encrypted := encryptTestPayload(t, payload)
		if len(encrypted) <= headerLen {
			t.Fatalf("encrypted size %d too small for payload %d", len(encrypted), size)
		}
		if string(encrypted[:8]) != backupMagic {
			t.Fatalf("magic = %q, want %q", encrypted[:8], backupMagic)
		}
		if version := binary.BigEndian.Uint16(encrypted[8:10]); version != currentFormat {
			t.Fatalf("version = %d, want %d", version, currentFormat)
		}
		if size > 0 && bytes.Contains(encrypted, payload[:min(size, 64)]) {
			t.Fatalf("encrypted payload contains plaintext for size %d", size)
		}
		decrypted, err := decryptTestPayload(t, encrypted, testBackupPassword)
		if err != nil {
			t.Fatalf("decrypt size %d: %v", size, err)
		}
		if !bytes.Equal(decrypted, payload) {
			t.Fatalf("decrypted payload mismatch for size %d", size)
		}
	}
}

func TestBackupFormatRejectsWrongPassword(t *testing.T) {
	encrypted := encryptTestPayload(t, []byte("database snapshot"))
	if _, err := decryptTestPayload(t, encrypted, "wrong password!"); !errors.Is(err, ErrInvalidPassword) {
		t.Fatalf("wrong password error = %v, want ErrInvalidPassword", err)
	}
}

func TestBackupFormatDetectsTampering(t *testing.T) {
	encrypted := encryptTestPayload(t, bytes.Repeat([]byte("a"), 4096))
	tampered := append([]byte(nil), encrypted...)
	tampered[len(tampered)-10] ^= 0xff
	if _, err := decryptTestPayload(t, tampered, testBackupPassword); err == nil {
		t.Fatal("tampered ciphertext was accepted")
	}
	headerTampered := append([]byte(nil), encrypted...)
	headerTampered[40] ^= 0xff
	if _, err := decryptTestPayload(t, headerTampered, testBackupPassword); err == nil {
		t.Fatal("tampered nonce was accepted")
	}
}

func TestBackupFormatDetectsTruncation(t *testing.T) {
	encrypted := encryptTestPayload(t, bytes.Repeat([]byte("b"), 1024))
	withoutTerminator := encrypted[:len(encrypted)-recordLenLen]
	if _, err := decryptTestPayload(t, withoutTerminator, testBackupPassword); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("missing terminator error = %v, want io.ErrUnexpectedEOF", err)
	}
	truncated := encrypted[:len(encrypted)-100]
	if _, err := decryptTestPayload(t, truncated, testBackupPassword); err == nil {
		t.Fatal("truncated ciphertext was accepted")
	}
}

func TestBackupFormatRejectsForeignAndNewerFiles(t *testing.T) {
	if _, err := decryptTestPayload(t, []byte("not a backup file"), testBackupPassword); !errors.Is(err, ErrNotBackup) {
		t.Fatalf("foreign file error = %v, want ErrNotBackup", err)
	}
	encrypted := encryptTestPayload(t, []byte("payload"))
	newer := append([]byte(nil), encrypted...)
	binary.BigEndian.PutUint16(newer[8:10], currentFormat+1)
	if _, err := decryptTestPayload(t, newer, testBackupPassword); !errors.Is(err, ErrUnsupportedVersion) {
		t.Fatalf("newer version error = %v, want ErrUnsupportedVersion", err)
	}
}
