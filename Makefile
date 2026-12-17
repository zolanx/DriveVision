.PHONY: web build test vet check run docker

web:
	cd web && npm ci && npm run build

build: web
	go build -trimpath -o bin/drivevision ./cmd/drivevision

test:
	go test ./...

vet:
	go vet ./...

check: test vet build

run:
	DATA_DIR=./data go run ./cmd/drivevision serve

docker:
	docker build -t drivevision:v1 .
