.PHONY: web build test run docker

web:
	cd web && npm install && npm run build

build: web
	go build -trimpath -o bin/drivevision ./cmd/drivevision

test:
	go test ./...

run:
	DATA_DIR=./data go run ./cmd/drivevision serve

docker:
	docker build -f Dockerfile.v1 -t drivevision:v1 .
