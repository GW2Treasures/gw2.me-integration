FROM golang:1.27.5-alpine AS build
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go build -o /adapter .

FROM scratch
COPY --from=build /adapter /adapter
CMD ["/adapter"]
