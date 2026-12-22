FROM mcr.microsoft.com/dotnet/sdk:10.0.405-alpine3.25@sha256:13358777d2b00b97ba6b357a97a16907f57a87c36755c8acc78870a0a12f367c AS build
WORKDIR /app
COPY adapter.csproj ./
RUN dotnet restore
COPY Program.cs ./
RUN dotnet publish --no-restore --output /publish

# this image contains the tested library
FROM mcr.microsoft.com/dotnet/aspnet:10.0.16-alpine3.25@sha256:1a4be4c6917001c0b73a6274eaac9527babfc805d9b8bc9e2922a7b515daef8d
COPY --from=build /publish /app
CMD ["dotnet", "/app/adapter.dll"]
