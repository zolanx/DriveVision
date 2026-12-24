package backup

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"

	"golang.org/x/crypto/scrypt"
)

const (
	backupMagic = "DVBACKUP"

	currentFormat = 1
	kdfScrypt     = 1

	saltLen      = 16
	nonceLen     = 12
	keyLen       = 32
	gcmTagLen    = 16
	headerLen    = 48
	recordLenLen = 4

	scryptN = 1 << 15
	scryptR = 8
	scryptP = 1

	// chunkSize bounds memory use while still authenticating the whole stream
	// through one GCM tag per chunk plus an authenticated terminator record.
	chunkSize = 1 << 20
)

var (
	ErrNotBackup          = errors.New("不是盘影备份文件。")
	ErrUnsupportedVersion = errors.New("不支持的备份文件版本。")
	ErrCorrupt            = errors.New("备份文件已损坏。")
	ErrInvalidPassword    = errors.New("备份密码错误或文件已损坏。")
)

func writeHeader(dst io.Writer, password string) (cipher.AEAD, [nonceLen]byte, error) {
	var baseNonce [nonceLen]byte
	salt := make([]byte, saltLen)
	if _, err := rand.Read(salt); err != nil {
		return nil, baseNonce, fmt.Errorf("generate backup salt: %w", err)
	}
	if _, err := rand.Read(baseNonce[:]); err != nil {
		return nil, baseNonce, fmt.Errorf("generate backup nonce: %w", err)
	}
	aead, err := newAEAD(password, salt)
	if err != nil {
		return nil, baseNonce, err
	}
	header := make([]byte, headerLen)
	copy(header[0:8], backupMagic)
	binary.BigEndian.PutUint16(header[8:10], currentFormat)
	header[10] = kdfScrypt
	binary.BigEndian.PutUint32(header[12:16], scryptN)
	header[16] = scryptR
	header[17] = scryptP
	header[18] = keyLen
	copy(header[20:36], salt)
	copy(header[36:48], baseNonce[:])
	if _, err := dst.Write(header); err != nil {
		return nil, baseNonce, err
	}
	return aead, baseNonce, nil
}

func readHeader(src io.Reader, password string) (cipher.AEAD, [nonceLen]byte, error) {
	var baseNonce [nonceLen]byte
	header := make([]byte, headerLen)
	if _, err := io.ReadFull(src, header); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, baseNonce, ErrNotBackup
		}
		return nil, baseNonce, err
	}
	if string(header[0:8]) != backupMagic {
		return nil, baseNonce, ErrNotBackup
	}
	if binary.BigEndian.Uint16(header[8:10]) != currentFormat {
		return nil, baseNonce, ErrUnsupportedVersion
	}
	if header[10] != kdfScrypt || header[18] != keyLen || header[11] != 0 || header[19] != 0 {
		return nil, baseNonce, ErrCorrupt
	}
	cost := binary.BigEndian.Uint32(header[12:16])
	blockSize := header[16]
	parallel := header[17]
	if cost < 2 || cost > 1<<22 || blockSize < 1 || blockSize > 64 || parallel < 1 || parallel > 16 {
		return nil, baseNonce, ErrCorrupt
	}
	salt := header[20:36]
	key, err := scrypt.Key([]byte(password), salt, int(cost), int(blockSize), int(parallel), keyLen)
	if err != nil {
		return nil, baseNonce, ErrCorrupt
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, baseNonce, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, baseNonce, err
	}
	copy(baseNonce[:], header[36:48])
	return aead, baseNonce, nil
}

func newAEAD(password string, salt []byte) (cipher.AEAD, error) {
	key, err := scrypt.Key([]byte(password), salt, scryptN, scryptR, scryptP, keyLen)
	if err != nil {
		return nil, fmt.Errorf("derive backup key: %w", err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func chunkNonce(base [nonceLen]byte, counter uint64) [nonceLen]byte {
	nonce := base
	carry := counter
	for index := nonceLen - 1; index >= 0 && carry > 0; index-- {
		sum := uint64(nonce[index]) + (carry & 0xff)
		nonce[index] = byte(sum)
		carry = (carry >> 8) + (sum >> 8)
	}
	return nonce
}

// encryptWriter encrypts a stream as a sequence of independently sealed
// chunks, ending with a zero-length terminator record so truncation is
// detectable.
type encryptWriter struct {
	dst       io.Writer
	aead      cipher.AEAD
	baseNonce [nonceLen]byte
	counter   uint64
	buf       []byte
	closed    bool
}

func newEncryptWriter(dst io.Writer, password string) (*encryptWriter, error) {
	aead, baseNonce, err := writeHeader(dst, password)
	if err != nil {
		return nil, err
	}
	return &encryptWriter{dst: dst, aead: aead, baseNonce: baseNonce, buf: make([]byte, 0, chunkSize)}, nil
}

func (w *encryptWriter) Write(p []byte) (int, error) {
	if w.closed {
		return 0, errors.New("backup writer is closed")
	}
	written := 0
	for len(p) > 0 {
		space := chunkSize - len(w.buf)
		if space > len(p) {
			space = len(p)
		}
		w.buf = append(w.buf, p[:space]...)
		p = p[space:]
		written += space
		if len(w.buf) == chunkSize {
			if err := w.flush(); err != nil {
				return written, err
			}
		}
	}
	return written, nil
}

func (w *encryptWriter) flush() error {
	if len(w.buf) == 0 {
		return nil
	}
	nonce := chunkNonce(w.baseNonce, w.counter)
	w.counter++
	sealed := w.aead.Seal(nil, nonce[:], w.buf, nil)
	var length [recordLenLen]byte
	binary.BigEndian.PutUint32(length[:], uint32(len(sealed)))
	if _, err := w.dst.Write(length[:]); err != nil {
		return err
	}
	if _, err := w.dst.Write(sealed); err != nil {
		return err
	}
	w.buf = w.buf[:0]
	return nil
}

func (w *encryptWriter) Close() error {
	if w.closed {
		return nil
	}
	w.closed = true
	if err := w.flush(); err != nil {
		return err
	}
	var terminator [recordLenLen]byte
	_, err := w.dst.Write(terminator[:])
	return err
}

type decryptReader struct {
	src       io.Reader
	aead      cipher.AEAD
	baseNonce [nonceLen]byte
	counter   uint64
	pending   []byte
	done      bool
}

func newDecryptReader(src io.Reader, password string) (*decryptReader, error) {
	aead, baseNonce, err := readHeader(src, password)
	if err != nil {
		return nil, err
	}
	return &decryptReader{src: src, aead: aead, baseNonce: baseNonce}, nil
}

func (r *decryptReader) Read(p []byte) (int, error) {
	for len(r.pending) == 0 {
		if r.done {
			return 0, io.EOF
		}
		var length [recordLenLen]byte
		if _, err := io.ReadFull(r.src, length[:]); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return 0, io.ErrUnexpectedEOF
			}
			return 0, err
		}
		size := binary.BigEndian.Uint32(length[:])
		if size == 0 {
			r.done = true
			return 0, io.EOF
		}
		if size <= gcmTagLen || size > chunkSize+gcmTagLen {
			return 0, ErrCorrupt
		}
		sealed := make([]byte, size)
		if _, err := io.ReadFull(r.src, sealed); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return 0, io.ErrUnexpectedEOF
			}
			return 0, err
		}
		nonce := chunkNonce(r.baseNonce, r.counter)
		r.counter++
		plain, err := r.aead.Open(nil, nonce[:], sealed, nil)
		if err != nil {
			return 0, ErrInvalidPassword
		}
		r.pending = plain
	}
	n := copy(p, r.pending)
	r.pending = r.pending[n:]
	return n, nil
}
